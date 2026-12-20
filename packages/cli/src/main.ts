#!/usr/bin/env node
import { parseArgs } from "node:util";
import { connect, sources, workspaces } from "@fluxwren/db";
import { hashSecret, newSecret, newWriteKey } from "./keys.js";

const USAGE = `usage:
  fluxwren workspace create <name> [--json]
  fluxwren source create --workspace <id> --name <name> --type browser|server [--origin <url>]... [--json]

Until the admin API exists the CLI talks to Postgres through DATABASE_URL.`;

function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

async function main(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      workspace: { type: "string" },
      name: { type: "string" },
      type: { type: "string" },
      origin: { type: "string", multiple: true },
      json: { type: "boolean", default: false },
    },
  });
  const [noun, verb, arg] = positionals;
  const url = process.env["DATABASE_URL"] ?? fail("DATABASE_URL is not set");
  const db = connect(url);
  const print = (human: string, data: object) =>
    process.stdout.write(values.json ? `${JSON.stringify(data)}\n` : `${human}\n`);

  try {
    if (noun === "workspace" && verb === "create") {
      const name = arg ?? fail(USAGE);
      const [ws] = await db.insert(workspaces).values({ name }).returning();
      print(`workspace ${ws!.id}  ${ws!.name}`, { id: ws!.id, name: ws!.name });
    } else if (noun === "source" && verb === "create") {
      const workspaceId = values.workspace ?? fail("--workspace is required");
      const name = values.name ?? fail("--name is required");
      const type = values.type;
      if (type !== "browser" && type !== "server") fail("--type must be browser or server");
      const origins = (values.origin ?? []).map((o) => {
        try {
          return new URL(o).origin;
        } catch {
          return fail(`--origin ${o} is not a URL`);
        }
      });
      if (type === "browser" && origins.length === 0) fail("a browser source needs at least one --origin, such as https://shop.example");
      const writeKey = newWriteKey();
      const secret = type === "server" ? newSecret() : undefined;
      const [src] = await db
        .insert(sources)
        .values({
          workspaceId,
          name,
          type,
          writeKey,
          secretHash: secret === undefined ? null : hashSecret(secret),
          origins,
        })
        .returning();
      const lines = [`source     ${src!.id}  ${name} (${type})`, `write key  ${writeKey}`];
      if (secret !== undefined) lines.push(`secret     ${secret}  (shown once, store it now)`);
      print(lines.join("\n"), { id: src!.id, writeKey, ...(secret === undefined ? {} : { secret }) });
    } else {
      fail(USAGE);
    }
  } finally {
    await db.$client.end();
  }
}

try {
  await main(process.argv.slice(2));
} catch (err) {
  fail(`fluxwren: ${err instanceof Error ? err.message : String(err)}`);
}
