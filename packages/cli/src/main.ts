#!/usr/bin/env node
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { sql } from "drizzle-orm";
import { createAuth } from "@olanva/auth";
import {
  asSystem,
  connect,
  hashSecret,
  inWorkspace,
  members,
  newSecret,
  newWriteKey,
  sources,
  workspaces,
} from "@olanva/db";
import { TAIL_CHANNEL, TAIL_LOCK, type TailSummary } from "@olanva/spec";
import { planTypes } from "./types.js";

const USAGE = `usage:
  olanva admin create --email <email> [--name <name>] [--json]
  olanva workspace create <name> [--owner <email>] [--kind shop|leads|both] [--buyers people|companies|both] [--currency USD] [--json]
  olanva source create --workspace <id> --name <name> --type browser|server [--origin <url>]... [--auth writeKey] [--json]
  olanva tail [--workspace <id>] [--source <id>] [--event <name>] [--id <anonymous or user id>] [--json]
  olanva replay --destination <name>... (--dead | --from <time> --to <time>) [--force] [--json]
  olanva erase (--email <e> | --phone <p> | --user-id <id> | --anonymous-id <id> | --id <type>:<value>) [--json]
  olanva export (--email <e> | --phone <p> | --user-id <id> | --anonymous-id <id> | --id <type>:<value>) --out <file>
  olanva doctor [--json]
  olanva types [--out <file>]

admin, workspace, source and tail are operator commands over DATABASE_URL.
replay, erase, export, doctor and types use the admin API: OLANVA_API_URL and OLANVA_API_KEY (made in the console).`;

function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

type TailFilter = {
  workspace?: string | undefined;
  source?: string | undefined;
  event?: string | undefined;
  id?: string | undefined;
  json?: boolean | undefined;
};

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
    process.stdout.write(
      f.json ? `${msg.payload}\n` : `${e.rcv}  ${e.type.padEnd(8)} ${(e.event ?? "").padEnd(24)} ${who}  ${e.id}\n`,
    );
  });
  await client.query(`listen ${TAIL_CHANNEL}`);
  await client.query("select pg_advisory_lock_shared($1, $2)", [...TAIL_LOCK]);
  process.stderr.write("tailing, ctrl-c to stop\n");
  await done;
  client.release();
}

// A client for the admin API, as the key's user in the key's workspace.
async function api() {
  const base = (process.env["OLANVA_API_URL"] ?? fail("OLANVA_API_URL is not set")).replace(/\/$/, "");
  const key =
    process.env["OLANVA_API_KEY"] ?? fail("OLANVA_API_KEY is not set. Make one in the console under API keys");
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${base}/api/v1${path}`, {
      method,
      headers: {
        authorization: `Bearer ${key}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const json = (await res.json().catch(() => ({}))) as any;
    if (!res.ok)
      fail(
        `${method} ${path}: ${res.status} ${json?.error?.message ?? ""}${json?.error?.issues ? `\n${JSON.stringify(json.error.issues, null, 2)}` : ""}`,
      );
    return json;
  };
  const { workspaces } = await call("GET", "/workspaces");
  const ws = workspaces[0]?.id ?? fail("this API key has no workspace");
  return { call, ws: `/w/${ws}` };
}

type ReplayFlags = {
  destination?: string[] | undefined;
  dead?: boolean | undefined;
  from?: string | undefined;
  to?: string | undefined;
  force?: boolean | undefined;
};

// B36: asks for a replay and waits for the worker's report.
async function replay(f: ReplayFlags, print: (human: string, data: object) => void): Promise<void> {
  if (!f.destination?.length) fail("--destination is required");
  if (!f.dead && !(f.from && f.to)) fail("give --dead, or --from and --to");
  const iso = (s: string) =>
    Number.isNaN(Date.parse(s))
      ? fail(`${s} is not a time, use ISO 8601 such as 2026-12-01T00:00:00Z`)
      : new Date(s).toISOString();
  const { call, ws } = await api();
  const { replay: r } = await call("POST", `${ws}/replays`, {
    destinations: f.destination,
    mode: f.dead ? "dead" : "range",
    ...(f.dead ? {} : { from: iso(f.from!), to: iso(f.to!) }),
    force: f.force ?? false,
  });
  process.stderr.write(`replay ${r.id} queued, waiting for the worker\n`);
  const giveUp = Date.now() + 10 * 60_000;
  for (;;) {
    if (Date.now() > giveUp)
      fail(
        `replay ${r.id} is still waiting after 10 minutes. Is the worker running? Check it with: docker compose logs worker`,
      );
    const { replay: now } = await call("GET", `${ws}/replays/${r.id}`);
    if (now.status === "failed") fail(`replay ${r.id} failed: ${now.report?.error ?? "unknown error"}`);
    if (now.status === "done") {
      const p = now.report;
      const lines = [
        `resent        ${p.resent}`,
        `already sent  ${p.alreadySent}  (use --force to send again)`,
        `too old       ${p.tooOld.count}  (not sent, past the vendor's limit)`,
      ];
      if (p.noConsent) lines.push(`no consent    ${p.noConsent}`);
      if (p.notRouted)
        lines.push(`not routed    ${p.notRouted}  (the destination's rules do not send these on the server)`);
      if (p.notConfigured.length) lines.push(`not replayable: ${p.notConfigured.join(", ")}`);
      print(lines.join("\n"), p);
      return;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
}

type Who = {
  email?: string | undefined;
  phone?: string | undefined;
  "user-id"?: string | undefined;
  "anonymous-id"?: string | undefined;
  id?: string | undefined;
};

// The one identifier given, as type and value.
function who(f: Who): { type: string; value: string } {
  const given = [
    f.email !== undefined && { type: "email", value: f.email },
    f.phone !== undefined && { type: "phone", value: f.phone },
    f["user-id"] !== undefined && { type: "user_id", value: f["user-id"] },
    f["anonymous-id"] !== undefined && { type: "anonymous_id", value: f["anonymous-id"] },
    f.id !== undefined && { type: f.id.split(":")[0] ?? "", value: f.id.split(":").slice(1).join(":") },
  ].filter((x): x is { type: string; value: string } => !!x);
  if (given.length !== 1) fail("give one identifier: --email, --phone, --user-id, --anonymous-id or --id type:value");
  return given[0]!;
}

// B90, B94: asks for a privacy request and waits for the worker.
async function privacy(kind: "erase" | "export", f: Who) {
  const { call, ws } = await api();
  const { request } = await call("POST", `${ws}/privacy/requests`, { kind, ...who(f) });
  process.stderr.write(`${kind} ${request.id} queued, waiting for the worker\n`);
  const giveUp = Date.now() + 10 * 60_000;
  for (;;) {
    if (Date.now() > giveUp)
      fail(
        `${kind} ${request.id} is still waiting after 10 minutes. Is the worker running? Check it with: docker compose logs worker`,
      );
    const { request: now } = await call("GET", `${ws}/privacy/requests/${request.id}`);
    if (now.status === "failed") fail(`${kind} ${request.id} failed: ${now.report?.error ?? "unknown error"}`);
    if (now.status === "done") return { call, ws, request: now };
    await new Promise((r) => setTimeout(r, 1000));
  }
}

// B92: what each destination said. A requested one is confirmed later, shown in the console.
async function erase(f: Who, print: (human: string, data: object) => void) {
  const { request } = await privacy("erase", f);
  const r = request.report;
  const lines = [
    r.profile
      ? `profile ${r.profile} (${r.identifiers} identifiers) suppressed`
      : `no profile found, ${r.identifiers} identifier suppressed`,
    `raw log keys deleted: ${r.keysDeleted}`,
    ...r.destinations.map(
      (d: { destination: string; title: string; status: string; message?: string }) =>
        `${d.destination} (${d.title}): ${d.status === "not offered" ? "deletion not offered by vendor" : d.status}${d.message ? `, ${d.message}` : ""}`,
    ),
  ];
  print(lines.join("\n"), r);
}

async function exportFile(f: Who & { out?: string | undefined }) {
  if (!f.out) fail("--out is required, the file to write");
  const { call, ws, request } = await privacy("export", f);
  const file = await call("GET", `${ws}/privacy/requests/${request.id}/file`);
  writeFileSync(f.out, JSON.stringify(file, null, 2));
  process.stderr.write(`wrote ${f.out}: ${request.report.events} events, ${request.report.sends} sends\n`);
}

// B173: the setup checklist from the CLI. Exits 1 naming each item that is not true now.
async function doctor(json: boolean): Promise<void> {
  const { call, ws } = await api();
  const list = (await call("GET", `${ws}/checklist`)) as {
    items: { id: string; title: string; ok: boolean; missing?: string; warning?: string }[];
  };
  const failing = list.items.filter((i) => !i.ok);
  if (json) process.stdout.write(`${JSON.stringify(list)}\n`);
  else
    for (const i of list.items)
      process.stdout.write(
        `${i.ok ? "ok  " : "FAIL"}  ${i.title}${i.ok ? "" : `\n      ${i.missing ?? i.warning ?? ""}`}\n`,
      );
  if (failing.length) {
    process.stderr.write(`failing: ${failing.map((i) => i.id).join(", ")}\n`);
    process.exit(1);
  }
}

// B62: the published plan as types, to stdout or a file the site's tsconfig includes.
async function types(out: string | undefined): Promise<void> {
  const { call, ws } = await api();
  const { versions } = (await call("GET", `${ws}/versions`)) as { versions: { version: number }[] };
  const latest = versions[0] ?? fail("nothing is published yet, so there is no plan to type");
  const { version } = (await call("GET", `${ws}/versions/${latest.version}`)) as {
    version: { body: { plan?: Record<string, object> } };
  };
  const text = planTypes(version.body.plan ?? {}, latest.version);
  if (out) {
    writeFileSync(out, text);
    process.stderr.write(`wrote ${out}\n`);
  } else process.stdout.write(text);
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
      kind: { type: "string" },
      buyers: { type: "string" },
      currency: { type: "string" },
      type: { type: "string" },
      origin: { type: "string", multiple: true },
      auth: { type: "string" },
      destination: { type: "string", multiple: true },
      dead: { type: "boolean", default: false },
      from: { type: "string" },
      to: { type: "string" },
      force: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      out: { type: "string" },
      phone: { type: "string" },
      "user-id": { type: "string" },
      "anonymous-id": { type: "string" },
    },
  });
  const [noun, verb, arg] = positionals;
  const print = (human: string, data: object) =>
    process.stdout.write(values.json ? `${JSON.stringify(data)}\n` : `${human}\n`);
  if (noun === "replay") return replay(values, print);
  if (noun === "doctor") return doctor(values.json ?? false);
  if (noun === "erase") return erase(values, print);
  if (noun === "export") return exportFile(values);
  if (noun === "types") return types(values.out);
  const url = process.env["DATABASE_URL"] ?? fail("DATABASE_URL is not set");
  const db = connect(url);

  try {
    if (noun === "admin" && verb === "create") {
      // Another instance admin, or one again when none can sign in. The first is made in the browser (B384).
      const email = values.email ?? fail("--email is required");
      const auth = createAuth({
        pool: db.$client,
        secret: process.env["OLANVA_AUTH_SECRET"] ?? fail("OLANVA_AUTH_SECRET is not set"),
        baseURL: process.env["OLANVA_PUBLIC_URL"] ?? "http://localhost",
      });
      const existing = await db.$client.query<{ id: string }>(
        `update auth."user" set role = 'admin' where lower(email) = lower($1) returning id`,
        [email],
      );
      if (existing.rows[0]) {
        print(`${email} already exists and is now an instance admin`, { id: existing.rows[0].id, email });
      } else {
        const password = randomBytes(18).toString("base64url");
        const { user } = await auth.api.createUser({
          body: {
            email,
            password,
            name: values.name ?? email.split("@")[0]!,
            role: "admin",
            data: { emailVerified: true },
          },
        });
        print(`instance admin ${email}\npassword        ${password}  (shown once, change it after signing in)`, {
          id: user.id,
          email,
          password,
        });
      }
    } else if (noun === "workspace" && verb === "create") {
      const name = arg ?? fail(USAGE);
      const owner = values.owner;
      const kind = values.kind ?? "shop";
      if (kind !== "shop" && kind !== "leads" && kind !== "both") fail("--kind is how it sells: shop, leads or both");
      const buyers = values.buyers ?? "people";
      if (buyers !== "people" && buyers !== "companies" && buyers !== "both")
        fail("--buyers is who buys: people, companies or both");
      // What its reports are in (D39). Asked for in the console when it is left out.
      const currency = values.currency?.trim().toUpperCase();
      if (currency && !Intl.supportedValuesOf("currency").includes(currency))
        fail("--currency is what it reports in, such as USD");
      const ws = await asSystem(db, async (tx) => {
        const [w] = await tx
          .insert(workspaces)
          .values({ name, kind, buyers, ...(currency && { currency }) })
          .returning();
        if (owner) {
          const u = await tx.execute<{ id: string }>(
            sql`select id from auth."user" where lower(email) = lower(${owner})`,
          );
          if (!u.rows[0])
            fail(`no user with the email ${owner}. Create one with: olanva admin create --email ${owner}`);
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
      if (type === "browser" && origins.length === 0)
        fail("a browser source needs at least one --origin, such as https://shop.example");
      const auth = values.auth ?? "secret";
      if (auth !== "secret" && auth !== "writeKey") fail("--auth must be secret or writeKey");
      if (auth === "writeKey" && type !== "server") fail("--auth writeKey is for server sources");
      if (auth === "writeKey")
        process.stderr.write(
          "warning: this source accepts events with the write key alone, keep it on a private network\n",
        );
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
  fail(`olanva: ${err instanceof Error ? err.message : String(err)}`);
}
