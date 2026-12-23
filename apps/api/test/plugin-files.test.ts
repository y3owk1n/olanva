import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { catalogue } from "@olanva/destinations";
import { asksFor, Plugins } from "@olanva/plugins";
import { deliverDue } from "@olanva/worker";
import { harness, type Client } from "./harness.js";
import { entry } from "./pack.js";
import { sha, shop } from "./shop.js";

vi.setConfig({ testTimeout: 60_000 });

let h: Awaited<ReturnType<typeof harness>>;
let dir: string;
let running: Plugins;
// Far from this repo, so a plugin finds only what Olanva puts beside it.
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "olanva-files-"));
  h = await harness(
    () => new Date(),
    undefined,
    (db) => (running = new Plugins(db, { dir: join(dir, "plugins"), retryMs: 0 })),
  );
});
afterAll(async () => {
  await h.close();
  await rm(dir, { recursive: true, force: true });
});

const send = async (who: Client, path: string, file: Buffer | string) => {
  const res = await h.app.request(`/api/v1${path}`, {
    method: "POST",
    headers: { ...who.headers, "content-type": "application/octet-stream" },
    body: typeof file === "string" ? file : new Uint8Array(file),
  });
  return { status: res.status, body: (await res.json()) as any };
};
const look = (who: Client, file: Buffer | string) => send(who, "/plugins/file/inspect", file);
async function add(who: Client, file: Buffer | string) {
  const seen = await look(who, file);
  expect(seen.status, JSON.stringify(seen.body)).toBe(200);
  const r = await send(
    who,
    `/plugins/file?integrity=${encodeURIComponent(seen.body.plugin.integrity)}&allow=${asksFor(seen.body.plugin.manifest.modules).join()}`,
    file,
  );
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  await running.sync();
  return seen.body.plugin;
}

const rewards = {
  olanva: "tool",
  version: "1.0.0",
  name: "acme-rewards",
  title: "Acme Rewards",
  category: "messaging",
  purposes: ["marketing"],
  settings: [
    { key: "apiKey", title: "API key", secret: true },
    { key: "shop", title: "Shop id" },
  ],
  request: {
    url: "https://api.acme.example/shops/{{settings.shop}}/events",
    headers: { authorization: "Bearer {{settings.apiKey}}" },
    body: {
      type: "{{event.name}}",
      id: "{{event.id}}",
      member: { email: "{{person.email}}", key: "{{person.emailHashed}}", phone: "{{person.phone}}" },
      amount: "{{order.value}}",
      note: "Order {{order.id}}",
      gift: "{{properties.gift}}",
    },
  },
  events: { "Order Completed": "purchase" },
  needs: ["person.email"],
};
const json = (o: object) => JSON.stringify(o);

test("B284 a tool file sends each event it names, filled in from the event and the person, only to its own host", async () => {
  const asked: { url: string; init: RequestInit }[] = [];
  const vendor = (async (url: string, init: RequestInit) => {
    asked.push({ url: String(url), init });
    return new Response("{}", {
      status: asked.length === 3 ? 307 : 200,
      headers: { location: "https://elsewhere.example" },
    });
  }) as unknown as typeof fetch;
  const admin = await h.user("root", { admin: true });
  const mia = await h.user("mia");
  expect((await look(mia, json(rewards))).status).toBe(403);
  const plugin = await add(admin, json(rewards));
  expect(plugin).toMatchObject({
    kind: "tool",
    package: "acme-rewards",
    version: "1.0.0",
    manifest: {
      modules: [{ kind: "destination", name: "acme-rewards", hosts: ["api.acme.example"], purposes: ["marketing"] }],
    },
  });

  const s = await shop(
    h,
    {
      destinations: {
        club: {
          module: "acme-rewards:acme-rewards",
          connection: "club",
          settings: { shop: "a/b" },
          purposes: ["marketing"],
        },
      },
    },
    { club: { module: "acme-rewards:acme-rewards", secrets: { apiKey: "k-1" } } },
  );
  expect((await s.publish()).status).toBe(200);
  const context = { consent: { purposes: ["analytics", "marketing"], signals: { answered: true } } };
  const order = (id: string, email?: string) => ({
    type: "track",
    event: "Order Completed",
    messageId: id,
    anonymousId: id,
    properties: { order_id: "S1", value: 64, currency: "USD" },
    context: { ...context, ...(email && { traits: { email } }) },
  });
  await s.collect([
    order("o1", "Ana@Shop.example"),
    order("o2"),
    { ...order("o3", "ana@shop.example"), event: "Signed Up" },
  ]);
  while ((await deliverDue({ ...(await s.deps()), fetch: vendor })) > 0);
  expect(asked).toHaveLength(1);
  expect(asked[0]!.url).toBe("https://api.acme.example/shops/a%2Fb/events");
  expect(asked[0]!.init).toMatchObject({
    method: "POST",
    redirect: "manual",
    headers: { authorization: "Bearer k-1" },
  });
  // What the event lacks is left out, and an amount stays a number.
  expect(JSON.parse(String(asked[0]!.init.body))).toEqual({
    type: "purchase",
    id: "o1",
    member: { email: "Ana@Shop.example", key: sha("ana@shop.example") },
    amount: 64,
    note: "Order S1",
  });
  const why = async (id: string) => (await s.mia.get(`${s.path}/events/${id}`)).body.deliveries?.[0]?.skipReason;
  expect(await why("o2")).toBe("it has no email, which Acme Rewards needs");

  // The file comes back as it went in.
  const back = await h.app.request("/api/v1/plugins/file?package=acme-rewards", { headers: admin.headers });
  expect(back.headers.get("content-disposition")).toBe('attachment; filename="acme-rewards-1.0.0.json"');
  expect(await back.json()).toEqual(rewards);
});

test("B284 a tool file that could reach past what it shows is refused, and says where", async () => {
  const admin = await h.user("root", { admin: true });
  const bad = async (change: (f: any) => void) => {
    const f = structuredClone(rewards) as any;
    change(f);
    const r = await look(admin, json(f));
    expect(r.status).toBe(400);
    return r.body.error.message as string;
  };
  expect(await bad((f) => (f.request.url = "https://{{settings.shop}}/events"))).toMatch(
    /request\.url, a web address whose host is written out/,
  );
  expect(await bad((f) => (f.request.url = "https://api.acme.example@evil.example/"))).toMatch(/request\.url/);
  expect(await bad((f) => (f.request.url = "https://api.acme.example/{{person.email}}"))).toMatch(
    /\{\{person\.email\}\} is not one of its settings/,
  );
  expect(await bad((f) => (f.request.body.x = "{{secrets.other}}"))).toMatch(
    /request\.body\.x, \{\{secrets\.other\}\} is not something an event has/,
  );
  expect(await bad((f) => (f.request.body.x = "id {{person.emailHashed}}"))).toMatch(/stands alone/);
  expect((await look(admin, "hello")).body.error.message).toMatch(/neither a plugin packed as .tgz nor a tool file/);

  // A region in the host is one word and no more.
  const region = {
    ...structuredClone(rewards),
    name: "acme-region",
    request: { ...rewards.request, url: "https://{{settings.shop}}.acme.example/in" },
  };
  expect((await add(admin, json(region))).manifest.modules[0].hosts).toEqual(["*.acme.example"]);
  const module = catalogue["acme-region:acme-region"]!;
  let calls = 0;
  const go = (shopId: string) =>
    module.server!.send(
      [{}],
      { apiKey: "k", shop: shopId },
      {
        now: () => new Date(),
        fetch: (async (url: string) => (
          calls++,
          expect(url).toBe("https://eu.acme.example/in"),
          new Response("ok")
        )) as unknown as typeof fetch,
      },
    );
  expect(await go("evil.example/x#")).toMatchObject([{ ok: false, retryable: false }]);
  expect(await go("eu")).toMatchObject([{ ok: true }]);
  expect(calls).toBe(1);
});

// The plugin docs/plugins.md shows, as an author packs it.
async function packed(version: string, more: object = {}, change = (js: string) => js): Promise<Buffer> {
  const src = await mkdtemp(join(dir, "src-"));
  const docs = await readFile(resolve("../../docs/plugins.md"), "utf8");
  const pj = JSON.parse(/```json\n(\{\n  "name"[\s\S]*?\n\})\n```/.exec(docs)![1]!);
  const ts = /```ts\n(import \{ defineDestination[\s\S]*?)\n```/.exec(docs)![1]!;
  const js = ts
    .replace(", type Plugin }", " }")
    .replace("<{ url: string }>", "")
    .replace(/ as Record<string, unknown> \| undefined/, "")
    .replace("olanva: Plugin", "olanva");
  await mkdir(join(src, "dist"));
  await writeFile(join(src, "package.json"), JSON.stringify({ ...pj, version, ...more }));
  await writeFile(join(src, "dist/index.js"), change(js));
  const npm = resolve(dirname(process.execPath), "../lib/node_modules/npm/bin/npm-cli.js");
  const [out] = JSON.parse(
    execFileSync(process.execPath, [npm, "pack", "--json", "--ignore-scripts"], { cwd: src, encoding: "utf8" }),
  );
  return readFile(join(src, out.filename));
}

test("B284 a plugin packed with npm pack runs from its file, with Olanva's own kit and no registry", async () => {
  const admin = await h.user("root", { admin: true });
  const plugin = await add(admin, await packed("1.0.0"));
  expect(plugin).toMatchObject({ kind: "file", package: "olanva-order-alerts", version: "1.0.0" });
  expect(running.loaded.find((l) => l.package === "olanva-order-alerts")).toMatchObject({ status: "loaded" });
  const said = () =>
    catalogue["olanva-order-alerts:order-alerts"]!.map(
      {
        type: "track",
        event: "Order Completed",
        messageId: "m1",
        properties: { value: 70, currency: "USD", order_id: "1001" },
      },
      {},
    );
  expect(said()).toEqual({ text: "New order 1001: 70 USD" });

  // The same version packed again with other code takes its place.
  await add(admin, await packed("1.0.0", {}, (js) => js.replace("New order", "Sold")));
  expect(said()).toEqual({ text: "Sold 1001: 70 USD" });

  const listed = (await admin.get("/api/v1/plugins")).body.plugins.find(
    (p: any) => p.package === "olanva-order-alerts",
  );
  expect(listed).toMatchObject({ kind: "file", status: "loaded" });
  expect((await admin.del("/api/v1/plugins?package=olanva-order-alerts")).status).toBe(200);
  await running.sync();
  expect(catalogue["olanva-order-alerts:order-alerts"]).toBeUndefined();
});

test("B284 a plugin file that needs something not in it, or holds a path outside it, is refused before it is kept", async () => {
  const admin = await h.user("root", { admin: true });
  expect(
    (await look(admin, await packed("1.0.0", { dependencies: { "@olanva/plugin-kit": "0.1.0", lodash: "4.17.21" } })))
      .body.error.message,
  ).toMatch(/needs lodash, which isn't inside the file/);
  for (const [name, kind] of [
    ["package/../../../etc/x", "0"],
    ["package//abs", "0"],
    ["package/link", "2"],
  ] as const)
    expect(
      (await look(admin, gzipSync(Buffer.concat([entry(name, "x", kind), Buffer.alloc(1024)])))).body.error.message,
    ).toMatch(/can't be opened/);
  expect((await look(admin, Buffer.alloc(6 * 1024 * 1024))).body.error.message).toBe("A plugin file is at most 5 MB");
  expect((await look(admin, gzipSync(Buffer.alloc(60 * 1024 * 1024)))).body.error.message).toMatch(/can't be opened/);
});
