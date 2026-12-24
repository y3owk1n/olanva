// An API with connected apps, and stand-ins for the ones that are read.
import { createHash, createHmac } from "node:crypto";
import { catalogue } from "@olanva/catalogue";
import { asSystem } from "@olanva/db";
import { createIngest } from "@olanva/ingest";
import { type FakeVendor, fakeVendor, seedSource, via } from "@olanva/testkit";
import { VersionCache, deliverDue, pullSources, routeBatch } from "@olanva/worker";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect } from "vitest";
import { harness } from "./harness.js";

export let h: Awaited<ReturnType<typeof harness>>;
export let vendor: FakeVendor;
// The hour every part of it goes by.
export let clock = new Date();
export const setClock = (to: Date): void => void (clock = to);
export function useApp(): void {
  beforeAll(async () => {
    vendor = await fakeVendor();
    h = await harness(() => clock, via(vendor));
  });
  afterAll(async () => {
    await vendor.close();
    await h.close();
  });
}

// Routes until the queue is empty, then sends what is due.
export async function route(fetch?: typeof globalThis.fetch) {
  const versions = new VersionCache(h.t.db);
  await versions.refresh();
  const deps = { db: h.t.db, versions, catalogue, now: () => clock, secretKey: h.secretKey, ...(fetch && { fetch }) };
  while ((await routeBatch(deps)) > 0);
  while ((await deliverDue(deps)) > 0);
}

// A shop with a form tool that signs its webhooks like Typeform: "sha256=" and base64.
export const SETTINGS = {
  header: "typeform-signature",
  prefix: "sha256=",
  encoding: "base64",
  event: "Form Submitted",
  id: "event_id",
  email: "form_response.answers.email",
  properties: "form_response",
};

export async function forms(w?: Awaited<ReturnType<typeof h.workspace>>, name = "forms", extra: object = {}) {
  w ??= await h.workspace({ mia: { role: "owner" } });
  const mia = w.users.mia!;
  if (name === "forms")
    expect(
      (
        await mia.put(`${w.path}/connections/typeform`, {
          module: "signed-webhook",
          secrets: { signingSecret: "whsec-forms" },
        })
      ).status,
    ).toBe(200);
  const made = await mia.post(`${w.path}/sources`, {
    name,
    type: "connector",
    module: "signed-webhook",
    connection: "typeform",
    settings: { ...SETTINGS, ...extra },
  });
  expect(made.status).toBe(201);
  const ingest = createIngest(h.t.db, { now: () => clock, secretKey: h.secretKey });
  const send = (body: string, signature?: string) =>
    ingest.request(`/v1/hooks/${made.body.source.id}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(signature !== undefined && { "typeform-signature": signature }),
      },
      body,
    });
  const sign = (body: string, secret = "whsec-forms") =>
    `sha256=${createHmac("sha256", secret).update(body).digest("base64")}`;
  const signed = (body: object) => send(JSON.stringify(body), sign(JSON.stringify(body)));
  const health = async () => (await mia.get(`${w.path}/sources/${made.body.source.id}/health`)).body;
  return { ...w, mia, id: made.body.source.id as string, send, sign, signed, health };
}

// A connected app of any kind: its source and a way to call its webhook address.
export async function app(module: string, secrets: Record<string, string>, settings: object = {}) {
  const w = await h.workspace({ mia: { role: "owner" } });
  const mia = w.users.mia!;
  const keyed = Object.keys(secrets).length > 0;
  if (keyed) expect((await mia.put(`${w.path}/connections/${module}`, { module, secrets })).status).toBe(200);
  const made = await mia.post(`${w.path}/sources`, {
    name: module,
    type: "connector",
    module,
    ...(keyed && { connection: module }),
    settings,
  });
  expect(made.status).toBe(201);
  const ingest = createIngest(h.t.db, { now: () => clock, secretKey: h.secretKey });
  const send = (body: string, headers: Record<string, string>) =>
    ingest.request(`/v1/hooks/${made.body.source.id}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body,
    });
  const events = async (name: string) =>
    (await mia.get(`${w.path}/events?name=${encodeURIComponent(name)}`)).body.events as any[];
  const body = async (eventId: string) => (await mia.get(`${w.path}/events/${eventId}`)).body;
  return { ...w, mia, send, events, body };
}

// HubSpot at its HTTP boundary: search filtered, sorted and paged as the real one does it.
export type Row = { id: string; properties: Record<string, string> };

export function fakeHubspot() {
  const contacts: Row[] = [];
  const deals: Row[] = [];
  const links = new Map<string, string>();
  const fails = new Set<number>();
  // Contacts written through the upsert endpoint, by the portal the token reaches.
  const upserts: { portal: number; inputs: any[] }[] = [];
  const portals: Record<string, number> = { "Bearer pat-1": 111, "Bearer pat-2": 222 };
  // The time each search started from.
  const starts: number[] = [];
  let calls = 0;
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    const body = JSON.parse(String(init?.body ?? "{}"));
    const portal = portals[(init!.headers as Record<string, string>)["authorization"] ?? ""];
    if (url.origin !== "https://api.hubapi.com" || !portal) return json({ message: "no" }, 401);
    if (fails.has(++calls)) return json({ message: "try again" }, 500);
    if (url.pathname === "/account-info/v3/details") return json({ portalId: portal });
    if (url.pathname === "/crm/v3/objects/contacts/batch/upsert") {
      upserts.push({ portal, inputs: body.inputs });
      return json({ status: "COMPLETE", results: [] });
    }
    const search = url.pathname.match(/^\/crm\/v3\/objects\/(contacts|deals)\/search$/);
    if (search) {
      const f = body.filterGroups[0].filters[0];
      if (!body.after) starts.push(Number(f.value));
      const t = (r: Row) => Date.parse(r.properties[f.propertyName]!);
      const sorted = (search[1] === "contacts" ? contacts : deals)
        .filter((r) => t(r) >= Number(f.value))
        .sort((a, b) => t(a) - t(b));
      const from = Number(body.after ?? 0);
      return json({
        results: sorted.slice(from, from + body.limit),
        ...(from + body.limit < sorted.length && { paging: { next: { after: String(from + body.limit) } } }),
      });
    }
    if (url.pathname === "/crm/v4/associations/deals/contacts/batch/read") {
      return json({
        results: body.inputs
          .filter((i: any) => links.has(i.id))
          .map((i: any) => ({ from: { id: i.id }, to: [{ toObjectId: Number(links.get(i.id)) }] })),
      });
    }
    return json({ message: "not found" }, 404);
  };
  return { contacts, deals, links, fails, starts, upserts, fetch, calls: () => calls };
}

export async function hubspotSource(settings: object = {}, accessToken = "pat-1") {
  const w = await h.workspace({ mia: { role: "owner" } });
  const mia = w.users.mia!;
  expect((await mia.put(`${w.path}/connections/hubspot`, { module: "hubspot", secrets: { accessToken } })).status).toBe(
    200,
  );
  const made = await mia.post(`${w.path}/sources`, {
    name: "crm",
    type: "connector",
    module: "hubspot",
    connection: "hubspot",
    settings,
  });
  expect(made.status).toBe(201);
  const ids = async () =>
    (
      await asSystem(h.t.db, (tx) =>
        tx.execute<{ event_id: string; n: number }>(
          sql`select event_id, count(*)::int as n from ingest_queue where source_id = ${made.body.source.id} group by event_id`,
        ),
      )
    ).rows;
  return { ...w, mia, id: made.body.source.id as string, ids };
}

// A shop whose CRM has been connected for a year, its site's server sending what visitors did.
export async function crmShop(
  destination: { name: string; module: string; settings: object; secrets: object; events?: object },
  settings: object = {},
) {
  setClock(new Date());
  const s = await hubspotSource(settings);
  await asSystem(h.t.db, (tx) =>
    tx.execute(sql`update sources set created_at = created_at - interval '365 days' where id = ${s.id}`),
  );
  expect(
    (
      await s.mia.put(`${s.path}/connections/${destination.name}`, {
        module: destination.module,
        secrets: destination.secrets,
      })
    ).status,
  ).toBe(200);
  await s.mia.put(`${s.path}/draft`, {
    config: {
      v: 1,
      destinations: {
        [destination.name]: {
          module: destination.module,
          settings: destination.settings,
          connection: destination.name,
          purposes: ["necessary"],
          ...(destination.events && { events: destination.events }),
        },
      },
    },
  });
  expect((await s.mia.post(`${s.path}/publish`)).status).toBe(200);
  const site = await seedSource(h.t.db, "server", [], s.ws, "site");
  const ingest = createIngest(h.t.db, { now: () => clock });
  const visited = (batch: object[]) =>
    ingest.request("/v1/batch", {
      method: "POST",
      headers: { authorization: `Basic ${btoa(`${site.writeKey}:${site.secret}`)}` },
      body: JSON.stringify({ batch }),
    });
  const hs = fakeHubspot();
  const vendorFetch = via(vendor);
  const fetch: typeof globalThis.fetch = (input, init) =>
    String(input).startsWith("https://api.hubapi.com") ? hs.fetch(input, init) : vendorFetch(input, init);
  const pull = async () => {
    await pullSources({ db: h.t.db, now: () => clock, secretKey: h.secretKey, fetch });
    await route(fetch);
  };
  return { ...s, hs, visited, pull, fetch };
}

export const daysAgo = (n: number) => new Date(clock.getTime() - n * 86_400_000);

export const sha = (v: string) => createHash("sha256").update(v).digest("hex");

// Salesforce at its HTTP boundary: a token for client credentials, and SOQL read for its object and
// time filter, two records a batch.
export function fakeSalesforce() {
  const objects: Record<string, Record<string, any>[]> = { Lead: [], Contact: [], Opportunity: [] };
  const starts: string[] = [];
  const fails = new Set<number>();
  let queries = 0;
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const pages = new Map<string, { records: any[]; next?: string }>();
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname === "/services/oauth2/token") {
      const ok =
        (init!.headers as Record<string, string>)["authorization"] === `Basic ${btoa("ck-1:cs-1")}` &&
        String(init?.body) === "grant_type=client_credentials";
      return ok
        ? json({
            access_token: "sf-tok",
            instance_url: "https://acme.my.salesforce.com",
            id: "https://login.salesforce.com/id/00Dacme/005mia",
          })
        : json({ error: "invalid_client", error_description: "invalid client credentials" }, 400);
    }
    if ((init!.headers as Record<string, string>)["authorization"] !== "Bearer sf-tok")
      return json([{ message: "Session expired", errorCode: "INVALID_SESSION_ID" }], 401);
    if (fails.has(++queries)) return json([{ message: "try again" }], 503);
    const more = url.pathname.match(/\/query\/(.+)$/);
    const page = more ? pages.get(more[1]!) : undefined;
    if (page)
      return json({
        done: !page.next,
        records: page.records,
        ...(page.next && { nextRecordsUrl: `/services/data/v62.0/query/${page.next}` }),
      });
    const soql = url.searchParams.get("q") ?? "";
    // A single-currency org, as most are.
    if (soql.includes("CurrencyIsoCode"))
      return json(
        [{ message: "No such column 'CurrencyIsoCode' on entity 'Opportunity'", errorCode: "INVALID_FIELD" }],
        400,
      );
    const [, object, since] = soql.match(/FROM (\w+) WHERE SystemModstamp >= (\S+) ORDER BY/)!;
    starts.push(`${object} ${since}`);
    const rows = objects[object!]!.filter(
      (r) => Date.parse(r["SystemModstamp"].replace(/\+0000$/, "Z")) >= Date.parse(since!),
    ).sort((a, b) => a["SystemModstamp"].localeCompare(b["SystemModstamp"]));
    const batches = Array.from({ length: Math.ceil(rows.length / 2) }, (_, i) => rows.slice(i * 2, i * 2 + 2));
    batches.forEach(
      (records, i) =>
        i > 0 &&
        pages.set(`${object}-${queries}-${i}`, {
          records,
          ...(batches[i + 1] && { next: `${object}-${queries}-${i + 1}` }),
        }),
    );
    return json({
      done: batches.length < 2,
      records: batches[0] ?? [],
      ...(batches[1] && { nextRecordsUrl: `/services/data/v62.0/query/${object}-${queries}-1` }),
    });
  };
  return { objects, starts, fails, fetch };
}
