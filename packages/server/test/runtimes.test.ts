import { execFile } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { deriveEventId } from "@olanva/ids";
import { Miniflare } from "miniflare";
import { afterAll, beforeAll, expect, test } from "vitest";
import { startCollector } from "./collector.js";

const run = promisify(execFile);
const dist = fileURLToPath(new URL("../dist/index.js", import.meta.url));
let c: Awaited<ReturnType<typeof startCollector>>;

beforeAll(async () => {
  c = await startCollector();
});
afterAll(async () => {
  await c.close();
});

// The same probe in every runtime: one plain event and one from a request.
function probe(runtime: string, importFrom: string): string {
  return `import { createOlanva } from ${JSON.stringify(importFrom)};
export async function main() {
  const ol = createOlanva({ endpoint: ${JSON.stringify(c.endpoint)}, writeKey: ${JSON.stringify(c.writeKey)}, secret: ${JSON.stringify(c.secret)}, workspaceId: ${JSON.stringify(c.workspaceId)} });
  const a = ol.track("Runtime Checked", { runtime: ${JSON.stringify(runtime)} }, { userId: "u1", dedupKey: ${JSON.stringify(runtime)} });
  const req = new Request("https://shop.example/", { headers: { cookie: "_fbp=fb.1.2.3" } });
  const b = ol.fromRequest(req).track("Runtime Request", { runtime: ${JSON.stringify(runtime)} });
  await ol.flush();
  return [a, b];
}
`;
}

test("B26 the server SDK runs unchanged in Node, Bun, Deno and Cloudflare Workers", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ol-runtimes-"));
  const ids: Record<string, string[]> = {};

  // Not everyone has the others, so on a machine of one's own they are left out and said to be.
  const here = async (cmd: string) =>
    run(cmd, ["--version"]).then(
      () => true,
      () => false,
    );
  for (const [runtime, cmd] of [
    ["node", ["node"]],
    ["bun", ["bun", "run"]],
    ["deno", ["deno", "run", "--allow-net", "--allow-read"]],
  ] as const) {
    if (!process.env["CI"] && !(await here(cmd[0]))) {
      console.warn(`${runtime} isn't installed, so the server SDK was not tried in it`);
      continue;
    }
    const file = join(dir, `${runtime}.mjs`);
    await writeFile(file, `${probe(runtime, dist)}\nconsole.log(JSON.stringify(await main()));\n`);
    const { stdout } = await run(cmd[0], [...cmd.slice(1), file]);
    ids[runtime] = JSON.parse(stdout.trim()) as string[];
  }

  // Miniflare 5 takes a deploy manifest: module name to source.
  const mf = new Miniflare({
    workers: [
      {
        config: {
          name: "probe",
          compatibilityDate: "2026-12-01",
          manifest: {
            mainModule: "worker.mjs",
            modules: {
              "worker.mjs": {
                type: "esm",
                contents: `${probe("workers", "./sdk.mjs")}\nexport default { async fetch() { return Response.json(await main()); } };\n`,
              },
              "sdk.mjs": { type: "esm", contents: await readFile(dist, "utf8") },
            },
          },
        },
      },
    ],
  });
  try {
    ids["workers"] = (await (await mf.dispatchFetch("http://worker/")).json()) as string[];
  } finally {
    await mf.dispose();
  }

  const queued = await c.queued();
  for (const [runtime, [a, b]] of Object.entries(ids)) {
    const plain = queued.find((q) => q["messageId"] === a);
    const fromReq = queued.find((q) => q["messageId"] === b);
    expect(plain, runtime).toMatchObject({ event: "Runtime Checked", userId: "u1", properties: { runtime } });
    expect(fromReq, runtime).toMatchObject({ event: "Runtime Request", context: { cookies: { _fbp: "fb.1.2.3" } } });
  }
  // Each runtime derived the same id as the reference for its dedupKey.
  for (const [runtime, [a]] of Object.entries(ids))
    expect(a).toBe(deriveEventId(c.workspaceId, "Runtime Checked", runtime));
}, 60_000);
