#!/usr/bin/env node
import { randomBytes } from "node:crypto";
import { parseArgs } from "node:util";
import { sql } from "drizzle-orm";
import { createAuth } from "@fluxwren/auth";
import { asSystem, connect, hashSecret, inWorkspace, members, newSecret, newWriteKey, sources, workspaces } from "@fluxwren/db";
import { TAIL_CHANNEL, type TailSummary } from "@fluxwren/spec";

const USAGE = `usage:
  fluxwren admin create --email <email> [--name <name>] [--json]
  fluxwren workspace create <name> [--owner <email>] [--json]
  fluxwren source create --workspace <id> --name <name> --type browser|server [--origin <url>]... [--auth writeKey] [--json]
  fluxwren tail [--workspace <id>] [--source <id>] [--event <name>] [--id <anonymous or user id>] [--json]

These are operator commands. They talk to Postgres through DATABASE_URL.`;

function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

type TailFilter = { workspace?: string | undefined; source?: string | undefined; event?: string | undefined; id?: string | undefined; json?: boolean | undefined };

// Prints accepted events until interrupted (B12).
async function tail(db: ReturnType<typeof connect>, f: TailFilter): Promise<void> {
  const client = await db.$client.connect();
  const done = new Promise<void>((resolve) => {
    process.once("SIGINT", resolve);
    process.once("SIGTERM", resolve);
  });
  client.on("notification", (msg) => {
    if (msg.channel !== TAIL_CHANNEL || !msg.payload) return;
    const e = JSON.parse(msg.payload) as TailSummary;
    if (f.workspace && e.ws !== f.workspace) return;
    if (f.source && e.src !== f.source) return;
    if (f.event && e.event !== f.event) return;
    if (f.id && e.anonymousId !== f.id && e.userId !== f.id) return;
    const who = e.userId ?? e.anonymousId ?? "";
    process.stdout.write(f.json ? `${msg.payload}\n` : `${e.rcv}  ${e.type.padEnd(8)} ${(e.event ?? "").padEnd(24)} ${who}  ${e.id}\n`);
  });
  await client.query(`listen ${TAIL_CHANNEL}`);
  process.stderr.write("tailing, ctrl-c to stop\n");
  await done;
  client.release();
}

async function main(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      workspace: { type: "string" },
      source: { type: "string" },
      event: { type: "string" },
      id: { type: "string" },
      name: { type: "string" },
      email: { type: "string" },
      owner: { type: "string" },
      type: { type: "string" },
      origin: { type: "string", multiple: true },
      auth: { type: "string" },
      json: { type: "boolean", default: false },
    },
  });
  const [noun, verb, arg] = positionals;
  const url = process.env["DATABASE_URL"] ?? fail("DATABASE_URL is not set");
  const db = connect(url);
  const print = (human: string, data: object) =>
    process.stdout.write(values.json ? `${JSON.stringify(data)}\n` : `${human}\n`);

  try {
    if (noun === "admin" && verb === "create") {
      // The first instance admin comes from the server, so nobody can claim a new console from the web.
      const email = values.email ?? fail("--email is required");
      const auth = createAuth({
        pool: db.$client,
        secret: process.env["FW_AUTH_SECRET"] ?? fail("FW_AUTH_SECRET is not set"),
        baseURL: process.env["FW_PUBLIC_URL"] ?? "http://localhost",
      });
      const existing = await db.$client.query<{ id: string }>(`update auth."user" set role = 'admin' where lower(email) = lower($1) returning id`, [email]);
      if (existing.rows[0]) {
        print(`${email} already exists and is now an instance admin`, { id: existing.rows[0].id, email });
      } else {
        const password = randomBytes(18).toString("base64url");
        const { user } = await auth.api.createUser({ body: { email, password, name: values.name ?? email.split("@")[0]!, role: "admin" } });
        print(`instance admin ${email}\npassword        ${password}  (shown once, change it after signing in)`, { id: user.id, email, password });
      }
    } else if (noun === "workspace" && verb === "create") {
      const name = arg ?? fail(USAGE);
      const owner = values.owner;
      const ws = await asSystem(db, async (tx) => {
        const [w] = await tx.insert(workspaces).values({ name }).returning();
        if (owner) {
          const u = await tx.execute<{ id: string }>(sql`select id from auth."user" where lower(email) = lower(${owner})`);
          if (!u.rows[0]) fail(`no user with the email ${owner}. Create one with: fluxwren admin create --email ${owner}`);
          await tx.insert(members).values({ workspaceId: w!.id, userId: u.rows[0].id, role: "owner" });
        }
        return w!;
      });
      print(`workspace ${ws.id}  ${ws.name}`, { id: ws.id, name: ws.name });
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
      const auth = values.auth ?? "secret";
      if (auth !== "secret" && auth !== "writeKey") fail("--auth must be secret or writeKey");
      if (auth === "writeKey" && type !== "server") fail("--auth writeKey is for server sources");
      if (auth === "writeKey") process.stderr.write("warning: this source accepts events with the write key alone, keep it on a private network\n");
      const writeKey = newWriteKey();
      const secret = type === "server" && auth === "secret" ? newSecret() : undefined;
      const [src] = await inWorkspace(db, workspaceId, (tx) =>
        tx
        .insert(sources)
        .values({
          workspaceId,
          name,
          type,
          writeKey,
          secretHash: secret === undefined ? null : hashSecret(secret),
          origins,
          auth,
        })
        .returning(),
      );
      const lines = [`source     ${src!.id}  ${name} (${type})`, `write key  ${writeKey}`];
      if (secret !== undefined) lines.push(`secret     ${secret}  (shown once, store it now)`);
      print(lines.join("\n"), { id: src!.id, writeKey, ...(secret === undefined ? {} : { secret }) });
    } else if (noun === "tail") {
      await tail(db, values);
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
