import { afterAll, beforeAll, expect, test } from "vitest";
import { sql } from "drizzle-orm";
import { catalogue } from "@olanva/destinations";
import { asSystem } from "@olanva/db";
import { createIngest } from "@olanva/ingest";
import { seedSource } from "@olanva/testkit";
import { routeBatch, VersionCache } from "@olanva/worker";
import { harness } from "./harness.js";

let h: Awaited<ReturnType<typeof harness>>;
let clock = new Date();
beforeAll(async () => {
  h = await harness(() => clock);
});
afterAll(async () => {
  await h.close();
});

const routerDeps = async () => {
  const versions = new VersionCache(h.t.db);
  await versions.refresh();
  return { db: h.t.db, versions, catalogue, now: () => clock };
};
// Routes until the queue is empty, merge events included.
async function route() {
  const deps = await routerDeps();
  while ((await routeBatch(deps)) > 0);
}

async function shop(config?: object) {
  const w = await h.workspace({ mia: { role: "marketer" } });
  const web = await seedSource(h.t.db, "browser", ["https://shop.example"], w.ws, "web");
  const api = await seedSource(h.t.db, "server", [], w.ws, "api");
  if (config) {
    expect((await w.users.mia!.put(`${w.path}/draft`, { config: { v: 1, ...config } })).status).toBe(200);
    expect((await w.users.mia!.post(`${w.path}/publish`)).status).toBe(200);
  }
  const ingest = createIngest(h.t.db, { now: () => clock });
  const post = async (cookie: string, batch: object[], headers: Record<string, string> = {}) => {
    const r = await ingest.request("/v1/batch", {
      method: "POST",
      headers: { origin: "https://shop.example", cookie, ...headers },
      body: JSON.stringify({
        writeKey: web.writeKey,
        batch: batch.map((e) => ({ messageId: crypto.randomUUID(), ...e })),
      }),
    });
    expect(r.status).toBe(200);
    await route();
  };
  const fromWeb = (...batch: object[]) => post("", batch);
  // A visitor whose banner answered: the id the collector kept for them, and their events.
  const visitor = async (purposes: string[], clickIds?: Record<string, string>) => {
    const signals = { cmp: "onetrust", answered: true };
    const r = await ingest.request("/v1/consent", {
      method: "POST",
      headers: { origin: "https://shop.example" },
      body: JSON.stringify({ writeKey: web.writeKey, purposes, signals, ...(clickIds && { clickIds }) }),
    });
    const cookie = r.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");
    const anonymousId = ((await r.json()) as { anonymousId: string }).anonymousId;
    const context = { consent: { purposes, signals } };
    return {
      anonymousId,
      send: (...batch: object[]) =>
        post(
          cookie,
          batch.map((e) => ({ anonymousId, context, ...e })),
        ),
      // From a browser sending Sec-GPC: 1.
      gpc: (...batch: object[]) =>
        post(
          cookie,
          batch.map((e) => ({ anonymousId, context, ...e })),
          { "sec-gpc": "1" },
        ),
      // The banner answered again, with no event after it.
      answer: async (next: string[]) => {
        const a = await ingest.request("/v1/consent", {
          method: "POST",
          headers: { origin: "https://shop.example", cookie },
          body: JSON.stringify({ writeKey: web.writeKey, purposes: next, signals }),
        });
        expect(a.status).toBe(200);
        await route();
      },
    };
  };
  const fromApi = async (...batch: object[]) => {
    const r = await ingest.request("/v1/batch", {
      method: "POST",
      headers: { authorization: `Basic ${btoa(`${api.writeKey}:${api.secret}`)}` },
      body: JSON.stringify({ batch: batch.map((e) => ({ messageId: crypto.randomUUID(), ...e })) }),
    });
    expect(r.status).toBe(200);
    await route();
  };
  const by = async (type: string, value: string) => {
    const r = await w.users.mia!.get(`${w.path}/profiles?${type}=${encodeURIComponent(value)}`);
    return r.status === 200 ? r.body.profile : null;
  };
  const ids = (p: any) => p.identifiers.map((i: any) => `${i.type}:${i.value}`);
  return { ...w, web, api, fromWeb, fromApi, visitor, by, ids };
}

const granted = (...purposes: string[]) => ({ consent: { purposes, signals: { cmp: "onetrust", answered: true } } });

test("B70 B71 events sharing an identifier resolve to one profile, and identify joins earlier anonymous events to the user", async () => {
  const s = await shop();
  await s.fromWeb({ type: "page", anonymousId: "a1" });
  const before = await s.by("anonymous_id", "a1");
  await s.fromWeb({ type: "identify", anonymousId: "a1", userId: "u1", traits: { email: "Ann@Shop.Example " } });
  await s.fromWeb({ type: "identify", anonymousId: "a2", traits: { email: "ann@shop.example" } });
  const p = await s.by("user_id", "u1");
  expect(p.id).toBe(before.id);
  expect(s.ids(p)).toEqual(["anonymous_id:a1", "anonymous_id:a2", "email:ann@shop.example", "user_id:u1"]);
  expect((await s.by("anonymous_id", "a2")).id).toBe(p.id);
  expect((await s.by("email", "ANN@shop.example")).id).toBe(p.id);
});

test("B74 B77 a merge keeps the older profile, answers for the absorbed id, and sends Profile Merged to destinations that subscribe", async () => {
  const hook = (events?: object) => ({
    module: "webhook",
    settings: { url: "https://hooks.example/in" },
    ...(events && { events }),
  });
  const s = await shop({ destinations: { crm: hook({ "Profile Merged": {} }), ads: hook() } });
  await s.fromWeb({ type: "page", anonymousId: "a0" });
  await s.fromWeb({ type: "page", anonymousId: "a3" });
  await s.fromApi({ type: "identify", userId: "u9", traits: { email: "bo@shop.example" } });
  const [older, newer] = [await s.by("anonymous_id", "a3"), await s.by("user_id", "u9")];
  expect(older.id).not.toBe(newer.id);

  await s.fromWeb({ type: "identify", anonymousId: "a3", traits: { email: "bo@shop.example" } });
  const merged = await s.by("email", "bo@shop.example");
  expect(merged.id).toBe(older.id);
  expect(s.ids(merged)).toEqual(["anonymous_id:a3", "email:bo@shop.example", "user_id:u9"]);
  const absorbed = await s.users.mia!.get(`${s.path}/profiles/${newer.id}`);
  expect(absorbed.body.profile.id).toBe(older.id);

  const sent = (await s.users.mia!.get(`${s.path}/events?name=${encodeURIComponent("Profile Merged")}`)).body.events;
  expect(sent).toHaveLength(1);
  const merge = (await s.users.mia!.get(`${s.path}/events/${sent[0].eventId}`)).body;
  expect(merge.deliveries.map((d: any) => d.destination)).toEqual(["crm"]);
  expect(merge.copies[0].body).toMatchObject({
    type: "track",
    event: "Profile Merged",
    userId: "u9",
    properties: { profileId: older.id, mergedProfileId: newer.id },
  });

  // When the survivor merges into an older profile, every absorbed id is one hop from it.
  const oldest = await s.by("anonymous_id", "a0");
  await s.fromWeb({ type: "identify", anonymousId: "a0", traits: { email: "bo@shop.example" } });
  expect((await s.by("email", "bo@shop.example")).id).toBe(oldest.id);
  for (const id of [older.id, newer.id])
    expect((await s.users.mia!.get(`${s.path}/profiles/${id}`)).body.profile.id).toBe(oldest.id);
  const hops = await asSystem(h.t.db, (tx) =>
    tx.execute<{ merged_into: string }>(sql`select merged_into from profiles where id in (${older.id}, ${newer.id})`),
  );
  expect(hops.rows.map((r) => r.merged_into)).toEqual([oldest.id, oldest.id]);
});

test("B72 a link past a type's limit is refused and recorded, and the event resolves by its highest priority identifier", async () => {
  const s = await shop({ identity: { limits: { email: 2 } } });
  // A shared device: one browser, two people.
  await s.fromWeb({ type: "identify", anonymousId: "d1", userId: "u1" });
  await s.fromWeb({ type: "identify", anonymousId: "d1", userId: "u2" });
  await s.fromWeb({ type: "identify", anonymousId: "d1", userId: "u2" });
  const [u1, u2] = [await s.by("user_id", "u1"), await s.by("user_id", "u2")];
  expect(u1.id).not.toBe(u2.id);
  expect(s.ids(u1)).toEqual(["anonymous_id:d1", "user_id:u1"]);
  expect(s.ids(u2)).toEqual(["user_id:u2"]);
  expect(u2.refused).toEqual([
    {
      type: "anonymous_id",
      value: "d1",
      reason: expect.stringContaining("1 user_id"),
      count: 2,
      lastSeenAt: expect.any(String),
    },
  ]);
  // What the second person's event says of them stays theirs.
  await s.fromWeb({ type: "identify", anonymousId: "d1", userId: "u3", traits: { email: "u3@shop.example" } });
  expect(s.ids(await s.by("user_id", "u3"))).toEqual(["email:u3@shop.example", "user_id:u3"]);
  expect(s.ids(await s.by("user_id", "u1"))).toEqual(["anonymous_id:d1", "user_id:u1"]);
  expect((await s.by("user_id", "u3")).refused.map((r: any) => [r.type, r.value])).toEqual([["anonymous_id", "d1"]]);
  // No identifier is ever refused a link to itself.
  expect(
    (
      await asSystem(h.t.db, (tx) =>
        tx.execute(
          sql`select count(*)::int as n from refused_links where workspace_id = ${s.ws} and a_type = b_type and a_value = b_value`,
        ),
      )
    ).rows[0]!["n"],
  ).toBe(0);

  await s.fromWeb({ type: "identify", anonymousId: "d2", traits: { email: "one@shop.example" } });
  await s.fromWeb({ type: "identify", anonymousId: "d2", traits: { email: "two@shop.example" } });
  await s.fromWeb({ type: "identify", anonymousId: "d2", traits: { email: "three@shop.example" } });
  expect(s.ids(await s.by("anonymous_id", "d2"))).toEqual([
    "anonymous_id:d2",
    "email:one@shop.example",
    "email:two@shop.example",
  ]);
  // The email ranks above the anonymous id, so that event resolved to a profile of its own.
  const three = await s.by("email", "three@shop.example");
  expect(s.ids(three)).toEqual(["email:three@shop.example"]);
  expect(three.refused.map((r: any) => r.reason)).toEqual(["a profile keeps at most 2 email"]);
});

test("B73 a blocked identifier never links anything, and its event still routes", async () => {
  const s = await shop({ identity: { blocklist: ["shared@shop.example"] } });
  await s.fromWeb(
    { type: "identify", anonymousId: "b1", traits: { email: "shared@shop.example" } },
    { type: "identify", anonymousId: "b2", traits: { email: "SHARED@shop.example" } },
  );
  await s.fromWeb(
    { type: "identify", anonymousId: "b3", userId: "null", traits: { email: "test@example.com" } },
    { type: "identify", anonymousId: "b4", userId: "null", traits: { email: "test@example.com" } },
  );
  for (const [type, value] of [
    ["email", "shared@shop.example"],
    ["email", "test@example.com"],
    ["user_id", "null"],
  ])
    expect(await s.by(type!, value!)).toBeNull();
  const profiles = await Promise.all(["b1", "b2", "b3", "b4"].map((a) => s.by("anonymous_id", a)));
  expect(new Set(profiles.map((p) => p.id)).size).toBe(4);
  expect((await s.users.mia!.get(`${s.path}/events?anonymousId=b1`)).body.events).toHaveLength(1);
});

test("B75 a trait set later by the event's time wins, unless a source ranks higher for it, and a clock in the future pins nothing", async () => {
  const s = await shop({ identity: { traits: { tier: ["api"] } } });
  const at = (minutes: number) => new Date(clock.getTime() + minutes * 60_000).toISOString();
  // Arrives first, happened later.
  await s.fromWeb({ type: "identify", anonymousId: "t1", timestamp: at(-1), traits: { plan: "gold" } });
  await s.fromWeb({ type: "identify", anonymousId: "t1", timestamp: at(-5), traits: { plan: "silver" } });
  // The api source ranks first for tier, whatever the time.
  await s.fromWeb({ type: "identify", anonymousId: "t1", userId: "tu", timestamp: at(-4), traits: {} });
  await s.fromApi({ type: "identify", userId: "tu", timestamp: at(-3), traits: { tier: "vip" } });
  await s.fromWeb({ type: "identify", anonymousId: "t1", timestamp: at(-2), traits: { tier: "basic" } });
  // A browser clock a year ahead counts as the time it arrived.
  await s.fromWeb({
    type: "identify",
    anonymousId: "t1",
    timestamp: new Date(clock.getTime() + 365 * 86_400_000).toISOString(),
    traits: { color: "red" },
  });
  clock = new Date(clock.getTime() + 60_000);
  await s.fromWeb({ type: "identify", anonymousId: "t1", traits: { color: "blue" } });
  clock = new Date();

  const p = await s.by("anonymous_id", "t1");
  expect(Object.fromEntries(Object.entries(p.traits).map(([k, v]: [string, any]) => [k, [v.value, v.source]]))).toEqual(
    { plan: ["gold", "web"], tier: ["vip", "api"], color: ["blue", "web"] },
  );
});

test("B76 a profile by any identifier, with its identifiers, traits, consent and click ids, needs an admin key", async () => {
  const s = await shop();
  // The landing page's gclid, kept by the collector with the visitor's consent (B10).
  const v = await s.visitor(["analytics", "marketing"], { gclid: "G-1" });
  await s.fromWeb({ type: "page", anonymousId: "other" });
  await v.send({ type: "identify", traits: { email: "cy@shop.example", phone: "+1 (415) 555-0123", name: "Cy" } });
  const p = await s.by("phone", "+14155550123");
  expect(s.ids(p)).toEqual([`anonymous_id:${v.anonymousId}`, "email:cy@shop.example", "phone:+14155550123"]);
  expect(p.traits.name).toMatchObject({ value: "Cy", source: "web" });
  expect(p.consent).toMatchObject({
    analytics: { granted: true, source: "browser" },
    marketing: { granted: true },
    personalization: { granted: false },
  });
  expect(p.clickIds.gclid).toEqual({ value: "G-1", capturedAt: expect.any(String) });

  const key = (await s.users.mia!.post(`${s.path}/keys`, { name: "crm sync" })).body.key;
  const withKey = await h.app.request(`${s.path}/profiles?email=cy@shop.example`, {
    headers: { authorization: `Bearer ${key}` },
  });
  expect(((await withKey.json()) as any).profile.id).toBe(p.id);
  expect((await h.app.request(`${s.path}/profiles?email=cy@shop.example`)).status).toBe(401);
  expect(
    (
      await h.app.request(`${s.path}/profiles?email=cy@shop.example`, {
        headers: { authorization: `Bearer ${s.web.writeKey}` },
      })
    ).status,
  ).toBe(401);
  expect((await s.users.mia!.get(`${s.path}/profiles?email=nobody@shop.example`)).status).toBe(404);
});

test("B141 profiles never merge or read across workspaces", async () => {
  const [a, b] = [await shop(), await shop()];
  await a.fromApi({ type: "identify", userId: "same", traits: { email: "dee@shop.example" } });
  await b.fromApi({ type: "identify", userId: "same", traits: { email: "dee@shop.example" } });
  const [pa, pb] = [await a.by("email", "dee@shop.example"), await b.by("email", "dee@shop.example")];
  expect(pa.id).not.toBe(pb.id);
  expect((await b.users.mia!.get(`${b.path}/profiles/${pa.id}`)).status).toBe(404);
  expect((await a.users.mia!.get(`${b.path}/profiles/${pb.id}`)).status).toBe(404);
});

test("B57 B58 B209 an event with no browser consent goes by the profile's latest explicit choice, necessary only without one", async () => {
  const s = await shop({
    destinations: {
      ads: { module: "webhook", settings: { url: "https://hooks.example/in" }, purposes: ["marketing"] },
    },
  });
  const ads = async (userId: string) => {
    const id = crypto.randomUUID();
    await s.fromApi({ type: "track", event: "Deal Won", messageId: id, userId });
    const d = (await s.users.mia!.get(`${s.path}/events/${id}`)).body.deliveries[0];
    return d.status === "skipped" ? `skipped: ${d.skipReason}` : d.status;
  };
  // No choice on record.
  expect(await ads("nobody")).toMatch(/^skipped: /);

  const phone = await s.visitor(["analytics", "marketing"]);
  await phone.send({ type: "identify", userId: "cu" });
  expect(await ads("cu")).toBe("pending");
  // A default from the none adapter is not a choice. A later denial on another device is.
  await phone.send({ type: "page", context: { consent: { purposes: ["analytics"], signals: { cmp: "none" } } } });
  expect(await ads("cu")).toBe("pending");
  const laptop = await s.visitor(["analytics"]);
  await laptop.send({ type: "identify", userId: "cu" });
  expect(await ads("cu")).toMatch(/^skipped: /);
  expect((await s.by("user_id", "cu")).consent.marketing).toMatchObject({ granted: false, source: "browser" });

  // Reject all on the banner clears the visitor id, and still reaches the person's profile.
  const dan = await s.visitor(["analytics", "marketing"]);
  await dan.send({ type: "identify", traits: { email: "dan@shop.example" } });
  const before = await s.by("email", "dan@shop.example");
  await dan.answer([]);
  const id = crypto.randomUUID();
  await s.fromApi({
    type: "track",
    event: "Deal Won",
    messageId: id,
    userId: "crm-dan",
    context: { traits: { email: "dan@shop.example" } },
  });
  expect((await s.users.mia!.get(`${s.path}/events/${id}`)).body.deliveries[0].status).toBe("skipped");
  const after = await s.by("email", "dan@shop.example");
  expect(after.id).toBe(before.id);
  expect(after.consent.marketing).toMatchObject({ granted: false });

  // A withdrawal through the CRM outlasts the banner replaying the visitor's older grant.
  const eve = await s.visitor(["analytics", "marketing"]);
  await eve.send({ type: "identify", userId: "eve" });
  clock = new Date(clock.getTime() + 60_000);
  await s.fromApi({
    type: "identify",
    userId: "eve",
    context: { consent: { purposes: ["analytics"], signals: { answered: true } } },
  });
  clock = new Date(clock.getTime() + 60_000);
  await eve.send({ type: "page" });
  expect((await s.by("user_id", "eve")).consent.marketing).toMatchObject({ granted: false, source: "api" });

  // An opt-out alone (GPP's US opt-out, GPC under defaults) denies what it names, and leaves the rest.
  const grant = { consent: { purposes: ["analytics", "marketing", "personalization"], signals: { answered: true } } };
  for (const [userId, optOut] of [
    [
      "gia",
      (v: Awaited<ReturnType<typeof s.visitor>>) =>
        v.send({
          type: "identify",
          userId: "gia",
          context: {
            consent: { purposes: ["analytics"], signals: { cmp: "gpp", answered: false, optedOut: ["marketing"] } },
          },
        }),
    ],
    [
      "gil",
      (v: Awaited<ReturnType<typeof s.visitor>>) =>
        v.gpc({
          type: "identify",
          userId: "gil",
          context: { consent: { purposes: ["analytics", "marketing", "personalization"], signals: { cmp: "none" } } },
        }),
    ],
  ] as const) {
    await s.fromApi({ type: "identify", userId, context: grant });
    expect(await ads(userId)).not.toMatch(/^skipped/);
    clock = new Date(clock.getTime() + 60_000);
    await optOut(await s.visitor(["analytics"]));
    expect(await ads(userId)).toMatch(/^skipped: /);
    const { consent } = await s.by("user_id", userId);
    expect([consent.marketing.granted, consent.personalization.granted]).toEqual([false, true]);
  }
});

test("B206 a page-scoped id or a visitor who denied the identity purpose makes no profile, but a denial still reaches a known one", async () => {
  const s = await shop();
  const count = async () =>
    (
      await asSystem(h.t.db, (tx) =>
        tx.execute<{ n: number }>(sql`select count(*)::int as n from profiles where workspace_id = ${s.ws}`),
      )
    ).rows[0]!.n;
  await s.fromWeb({ type: "page", anonymousId: "e1", context: { ephemeral: true, ...granted() } });
  await s.fromWeb({
    type: "identify",
    anonymousId: "e2",
    traits: { email: "eve@shop.example" },
    context: granted("marketing"),
  });
  // Identity granted, but the id never came back as the ol_id cookie: the page's own (B5).
  await s.fromWeb({ type: "page", anonymousId: "e4", context: granted("analytics", "marketing") });
  expect(await count()).toBe(0);

  await s.fromApi({ type: "identify", userId: "ku", traits: { email: "kay@shop.example" } });
  await s.fromWeb({
    type: "identify",
    anonymousId: "e3",
    userId: "ku",
    traits: { plan: "pro" },
    context: granted("marketing"),
  });
  expect(await count()).toBe(1);
  const p = await s.by("user_id", "ku");
  expect(s.ids(p)).toEqual(["email:kay@shop.example", "user_id:ku"]);
  expect(p.traits.plan).toBeUndefined();
  expect(p.consent.analytics).toMatchObject({ granted: false });
});

test("B207 daily rollups count each profile's events and sum their value, and add up on a merge", async () => {
  const s = await shop();
  const rollup = async (profile: string) =>
    (
      await asSystem(h.t.db, (tx) =>
        tx.execute<{ event: string; count: number; value_sum: number }>(
          sql`select event, count, value_sum from rollups where workspace_id = ${s.ws} and profile_id = ${profile} order by event`,
        ),
      )
    ).rows;
  await s.fromWeb(
    { type: "track", event: "Order Completed", anonymousId: "r1", properties: { revenue: 10 } },
    { type: "track", event: "Order Completed", anonymousId: "r1", properties: { value: 15.5 } },
  );
  await s.fromApi({ type: "track", event: "Order Completed", userId: "ru", properties: { total: 4 } });
  await s.fromWeb({ type: "identify", anonymousId: "r1", userId: "ru" });
  const p = await s.by("user_id", "ru");
  expect(await rollup(p.id)).toEqual([{ event: "Order Completed", count: 3, value_sum: 29.5 }]);

  // One order sent from the browser and the server with one event id counts once (D8).
  const order = crypto.randomUUID();
  await s.fromWeb({
    type: "track",
    event: "Order Completed",
    messageId: order,
    anonymousId: "r1",
    properties: { value: 20 },
  });
  await s.fromApi({
    type: "track",
    event: "Order Completed",
    messageId: order,
    userId: "ru",
    properties: { value: 20 },
  });
  expect(await rollup(p.id)).toEqual([{ event: "Order Completed", count: 4, value_sum: 49.5 }]);

  // The browser copy links nothing (identity denied), so the server copy is the one counted.
  const denied = crypto.randomUUID();
  await s.fromWeb({
    type: "track",
    event: "Order Completed",
    messageId: denied,
    anonymousId: "r1",
    properties: { value: 5 },
    context: { consent: { purposes: ["marketing"], signals: {} } },
  });
  await s.fromApi({
    type: "track",
    event: "Order Completed",
    messageId: denied,
    userId: "ru",
    properties: { value: 5 },
  });
  expect(await rollup(p.id)).toEqual([{ event: "Order Completed", count: 5, value_sum: 54.5 }]);
});

test("B208 two routers working at once on events that share identifiers end with one profile and nothing parked", async () => {
  const s = await shop();
  const ingest = createIngest(h.t.db, { now: () => clock });
  // Every event shares the email, and half also carry the user id, in either order of first sight.
  const batch = Array.from({ length: 40 }, (_, i) => ({
    type: "identify",
    messageId: crypto.randomUUID(),
    anonymousId: `x${i % 4}`,
    traits: { email: "xu@shop.example" },
    ...(i % 2 && { userId: "xu" }),
  }));
  await ingest.request("/v1/batch", {
    method: "POST",
    headers: { origin: "https://shop.example" },
    body: JSON.stringify({ writeKey: s.web.writeKey, batch }),
  });
  const deps = await routerDeps();
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      while ((await routeBatch(deps, 3)) > 0);
    }),
  );
  await route();
  const left = await asSystem(h.t.db, (tx) =>
    tx.execute<{ n: number }>(sql`select count(*)::int as n from ingest_queue where workspace_id = ${s.ws}`),
  );
  expect(left.rows[0]!.n).toBe(0);
  const p = await s.by("user_id", "xu");
  expect(s.ids(p)).toEqual([
    "anonymous_id:x0",
    "anonymous_id:x1",
    "anonymous_id:x2",
    "anonymous_id:x3",
    "email:xu@shop.example",
    "user_id:xu",
  ]);
});

test("B214 a profile's activity counts its events across a merge, lists recent events from every merged profile, and names its audiences", async () => {
  const s = await shop();
  await s.fromWeb({ type: "track", event: "Order Completed", anonymousId: "c1", properties: { revenue: 20 } });
  await s.fromApi(
    { type: "track", event: "Order Completed", userId: "c9", properties: { revenue: 30 } },
    { type: "identify", userId: "c9", traits: { email: "cy@shop.example" } },
  );
  await s.fromWeb({ type: "identify", anonymousId: "c1", traits: { email: "cy@shop.example" } });
  const p = await s.by("email", "cy@shop.example");
  expect((await s.by("user_id", "c9")).id).toBe(p.id);
  await asSystem(h.t.db, (tx) =>
    tx.execute(
      sql`insert into audience_members (workspace_id, audience, profile_id, joined_at) values (${s.ws}, 'buyers', ${p.id}, now())`,
    ),
  );

  const a = (await s.users.mia!.get(`${s.path}/profiles/${p.id}/activity`)).body;
  expect(a.counts).toEqual([
    { event: "Order Completed", count: 2, value: 50, unrated: [], lastDay: expect.any(String) },
  ]);
  expect(
    a.recent
      .filter((e: any) => e.name === "Order Completed")
      .map((e: any) => e.source)
      .sort(),
  ).toEqual(["api", "web"]);
  // B225: all of a person's events, on the events list, from every merged profile.
  const theirs = (await s.users.mia!.get(`${s.path}/events?profile=${p.id}&name=Order%20Completed`)).body.events;
  expect(theirs.map((e: any) => e.source).sort()).toEqual(["api", "web"]);
  expect(a.audiences).toEqual([{ audience: "buyers", name: "buyers", joinedAt: expect.any(String) }]);
  const people = (await s.users.mia!.get(`${s.path}/profiles/recent`)).body.people;
  expect(people).toMatchObject([
    { id: p.id, lastSeenAt: expect.any(String), name: null, email: "cy@shop.example", phone: null, userId: "c9" },
  ]);
  // An event's page names the profile it resolved to.
  const order = a.recent.find((e: any) => e.source === "web" && e.name === "Order Completed");
  const detail = (await s.users.mia!.get(`${s.path}/events/${order.eventId}`)).body;
  expect(detail.copies[0].profileId).toEqual(expect.any(String));
});

test("B273 people come by who was here last, who kept the most of what they spent or who is new, and a part of a name finds them", async () => {
  const s = await shop();
  const at = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
  const file = (csv: string, spec: object) =>
    s.users.mia!.post(`${s.path}/imports`, {
      csv,
      spec: { type: "track", basis: { kind: "contract", purposes: ["analytics"] }, ...spec },
      confirmed: true,
    });
  await s.fromWeb(
    {
      type: "page",
      anonymousId: "a1",
      context: { page: { url: "https://shop.example/?utm_source=newsletter&utm_medium=email&utm_campaign=greens" } },
    },
    {
      type: "identify",
      anonymousId: "a1",
      traits: { email: "ann@shop.example", first_name: "Ann", last_name: "O'Lee_1" },
    },
    {
      type: "track",
      event: "Order Completed",
      anonymousId: "a1",
      properties: { order_id: "1", value: 80, currency: "USD" },
    },
  );
  // Bought more, long ago in a store, and gave some of it back.
  expect(
    (
      await file(`e,a,o,d\nbo@shop.example,200,2,${at(40)}\n`, {
        event: "Order Completed",
        offline: "store",
        currency: "USD",
        columns: { e: "email", a: "amount", o: "id", d: "timestamp" },
      })
    ).status,
  ).toBe(200);
  await route();
  expect(
    (
      await file(`o,a,d\n2,50,${at(20)}\n`, {
        event: "Order Refunded",
        currency: "USD",
        columns: { o: "property.order_id", a: "amount", d: "timestamp" },
      })
    ).status,
  ).toBe(200);
  await route();
  const list = async (q: string) =>
    (await s.users.mia!.get(`${s.path}/profiles/recent?${q}`)).body.people.map((p: any) => p.email);

  // The file came in just now, and says nothing of who was here.
  expect(await list("show=seen")).toEqual(["ann@shop.example"]);
  expect(await list("show=new")).toEqual(["ann@shop.example"]);
  expect(await list("show=spent")).toEqual(["bo@shop.example", "ann@shop.example"]);
  const [bo, ann] = (await s.users.mia!.get(`${s.path}/profiles/recent?show=spent`)).body.people;
  expect(bo).toMatchObject({ spent: 150, orders: 1, did: { name: "Order Refunded" }, came: null });
  expect(bo.lastSeenAt.slice(0, 10)).toBe(at(20).slice(0, 10));
  expect(ann).toMatchObject({
    spent: 80,
    orders: 1,
    name: "Ann O'Lee_1",
    came: { channel: "Email", campaign: "greens" },
  });
  expect(await list("q=n%20o%27l")).toEqual(["ann@shop.example"]);
  expect(await list("q=O@SHOP")).toEqual(["bo@shop.example"]);
  // What means anything in a search elsewhere is only itself here.
  expect(await list("q=%25")).toEqual([]);
  expect(await list("q=e_1")).toEqual(["ann@shop.example"]);

  // Their story, on the days it happened and where.
  const visits = (await s.users.mia!.get(`${s.path}/profiles/${bo.id}/story`)).body.visits;
  expect(visits.map((v: any) => [v.at.slice(0, 10), v.place, v.did[0].name])).toEqual([
    [at(20).slice(0, 10), "file", "Order Refunded"],
    [at(40).slice(0, 10), "store", "Order Completed"],
  ]);
});

test("B216 a profile keeps its first and latest campaign, each set whole, and a merge keeps the earlier first", async () => {
  const s = await shop();
  const page = (anonymousId: string, timestamp: string, context: object) =>
    s.fromWeb({ type: "page", anonymousId, timestamp, context });
  await page("m1", "2026-12-01T00:00:00Z", {
    page: { search: "?utm_source=google&utm_medium=cpc&utm_campaign=brand" },
  });
  await s.fromWeb({
    type: "track",
    event: "Signed Up",
    anonymousId: "m1",
    timestamp: "2026-12-10T00:00:00Z",
    context: { campaign: { source: "newsletter" } },
  });
  // An older visit arriving late is not the latest, but it is the first.
  await page("m1", "2026-11-20T00:00:00Z", {
    page: { url: "https://shop.example/?utm_source=tiktok&utm_campaign=launch" },
  });
  // An identify carries no campaign of its own.
  await s.fromWeb({
    type: "identify",
    anonymousId: "m1",
    traits: { email: "mo@shop.example" },
    context: { campaign: { source: "ignored" } },
  });
  const utm = (p: any) =>
    Object.fromEntries(
      Object.entries(p.traits)
        .filter(([k]) => k.includes("_utm_"))
        .map(([k, t]: [string, any]) => [k, t.value]),
    );
  expect(utm(await s.by("anonymous_id", "m1"))).toEqual({
    first_utm_source: "tiktok",
    first_utm_campaign: "launch",
    last_utm_source: "newsletter",
  });

  await page("m2", "2026-11-02T00:00:00Z", { campaign: { source: "partner", name: "fall" } });
  await s.fromWeb({ type: "identify", anonymousId: "m2", traits: { email: "mo@shop.example" } });
  expect(utm(await s.by("email", "mo@shop.example"))).toEqual({
    first_utm_source: "partner",
    first_utm_campaign: "fall",
    last_utm_source: "newsletter",
  });
});

test("B222 an audience lists who is in it now, newest joiners first, and a profile names its audiences as the marketer did", async () => {
  const s = await shop({
    audiences: { buyers: { name: "Bought before", rule: { event: "Order Completed", days: 90 }, destinations: [] } },
  });
  await s.fromApi(
    { type: "identify", userId: "d1", traits: { email: "dee@shop.example", first_name: "Dee", last_name: "Ko" } },
    { type: "identify", userId: "d2", traits: { email: "eli@shop.example" } },
    { type: "identify", userId: "d3", traits: { email: "fox@shop.example" } },
  );
  const [dee, eli, fox] = [await s.by("user_id", "d1"), await s.by("user_id", "d2"), await s.by("user_id", "d3")];
  await asSystem(h.t.db, (tx) =>
    tx.execute(sql`insert into audience_members (workspace_id, audience, profile_id, joined_at, left_at) values
      (${s.ws}, 'buyers', ${dee.id}, now() - interval '2 days', null),
      (${s.ws}, 'buyers', ${eli.id}, now() - interval '1 day', null),
      (${s.ws}, 'buyers', ${fox.id}, now() - interval '3 days', now())`),
  );
  const list = (await s.users.mia!.get(`${s.path}/audiences/buyers/members`)).body;
  expect(list).toEqual({
    total: 2,
    members: [
      { id: eli.id, name: null, email: "eli@shop.example", phone: null, userId: "d2", joinedAt: expect.any(String) },
      {
        id: dee.id,
        name: "Dee Ko",
        email: "dee@shop.example",
        phone: null,
        userId: "d1",
        joinedAt: expect.any(String),
      },
    ],
    next: null,
  });
  expect((await s.users.mia!.get(`${s.path}/profiles/${dee.id}/activity`)).body.audiences).toEqual([
    { audience: "buyers", name: "Bought before", joinedAt: expect.any(String) },
  ]);
});

test("B225 the audit log and privacy requests come a page at a time, with none repeated or skipped when many share a time", async () => {
  const s = await shop();
  // Privacy requests are an owner's to see.
  const mia = s.users.owner!;
  await asSystem(h.t.db, (tx) =>
    Promise.all([
      tx.execute(
        sql`insert into audit_log (workspace_id, actor, action, target, at) select ${s.ws}, 'mia', 'draft.save', 'x' || g, now() from generate_series(1, 70) g`,
      ),
      tx.execute(
        sql`insert into privacy_requests (workspace_id, kind, type, value, actor, status, created_at) select ${s.ws}, 'erase', 'email', 'p' || g || '@shop.example', 'mia', 'done', now() from generate_series(1, 70) g`,
      ),
    ]),
  );
  const all = async (list: string, key: string, id: (r: any) => string) => {
    const seen: string[] = [];
    let next: string | null = "";
    while (next !== null) {
      const page: any = (await mia.get(`${s.path}/${list}${next ? `?before=${encodeURIComponent(next)}` : ""}`)).body;
      seen.push(...page[key].map(id));
      next = page.next;
    }
    return seen;
  };
  const audit = await all("audit", "entries", (e) => e.target);
  expect(audit.filter((t) => t.startsWith("x"))).toHaveLength(70);
  expect(new Set(audit).size).toBe(audit.length);
  const asked = await all("privacy/requests", "requests", (r) => r.id);
  expect(asked).toHaveLength(70);
  expect(new Set(asked).size).toBe(70);
});

test("B225 events and an audience's members come a page at a time, with none repeated or skipped when many share a time", async () => {
  const s = await shop({
    audiences: { buyers: { name: "Buyers", rule: { event: "Order Completed", days: 90 }, destinations: [] } },
  });
  const mia = s.users.mia!;
  await asSystem(h.t.db, (tx) =>
    tx.execute(
      sql`insert into audience_members (workspace_id, audience, profile_id, joined_at) select ${s.ws}, 'buyers', gen_random_uuid(), now() from generate_series(1, 120)`,
    ),
  );
  const seen: string[] = [];
  let next: string | null = "";
  while (next !== null) {
    const page: any = (
      await mia.get(`${s.path}/audiences/buyers/members${next ? `?before=${encodeURIComponent(next)}` : ""}`)
    ).body;
    expect(page.total).toBe(120);
    seen.push(...page.members.map((m: any) => m.id));
    next = page.next;
  }
  expect(seen).toHaveLength(120);
  expect(new Set(seen).size).toBe(120);

  await s.fromApi(
    ...Array.from({ length: 60 }, (_, i) => ({
      type: "track",
      event: i % 3 ? "Product Viewed" : "Order Completed",
      userId: `u${i}`,
    })),
  );
  await s.fromWeb({ type: "page", anonymousId: "v1" });
  const all: string[] = [];
  let before: string | null = "";
  while (before !== null) {
    const page: any = (await mia.get(`${s.path}/events?limit=25&source=api${before ? `&before=${before}` : ""}`)).body;
    all.push(...page.events.map((e: any) => e.eventId));
    expect(page.events.every((e: any) => e.source === "api")).toBe(true);
    before = page.next;
  }
  expect(new Set(all).size).toBe(60);
  expect((await mia.get(`${s.path}/events?name=Order%20Completed`)).body.events).toHaveLength(20);
  expect((await mia.get(`${s.path}/events?type=page`)).body.events).toHaveLength(1);
});

test("B226 the events to pick from are those that arrived, with how often, and those the plan and codeless rules name", async () => {
  const s = await shop({
    plan: { "Lead Created": {}, "Demo Booked": {} },
    rules: { demo: { event: "Demo Booked", trigger: { on: "click", selector: "#demo" } } },
  });
  await s.fromApi(
    { type: "track", event: "Order Completed", userId: "u1" },
    { type: "track", event: "Order Completed", userId: "u2" },
    { type: "track", event: "Lead Created", userId: "u3" },
  );
  const names = (await s.users.mia!.get(`${s.path}/event-names`)).body.events;
  expect(names.slice(0, 3)).toEqual([
    {
      name: "Order Completed",
      count: 2,
      lastSeenAt: expect.any(String),
      planned: false,
      codeless: false,
      standard: true,
      sources: ["api"],
    },
    {
      name: "Lead Created",
      count: 1,
      lastSeenAt: expect.any(String),
      planned: true,
      codeless: false,
      standard: true,
      sources: ["api"],
    },
    { name: "Demo Booked", count: 0, lastSeenAt: null, planned: true, codeless: true, standard: false, sources: [] },
  ]);
  // Then the standard events not seen yet, so a new workspace has something to pick.
  expect(names.slice(3).map((e: any) => e.name)).toContain("Checkout Started");
  expect(names.slice(3).every((e: any) => e.count === 0 && e.standard)).toBe(true);
  const fresh = await shop();
  expect((await fresh.users.mia!.get(`${fresh.path}/event-names`)).body.events.map((e: any) => e.name)).toContain(
    "Order Completed",
  );
});

// A shop's own tablet, where two customers left their emails one after the other.
async function tablet() {
  const s = await shop();
  const t = await s.visitor(["analytics", "marketing"]);
  const order = (id: string, value: number) => ({
    type: "track",
    event: "Order Completed",
    properties: { order_id: id, value, currency: "USD" },
  });
  await t.send(
    { type: "identify", traits: { email: "ana@shop.example", first_name: "Ana", city: "Penang" } },
    {
      ...order("T-1", 40),
      context: { consent: { purposes: ["analytics", "marketing"] }, traits: { email: "ana@shop.example" } },
    },
  );
  await t.send(
    { type: "identify", traits: { email: "ben@shop.example", first_name: "Ben" } },
    {
      ...order("T-2", 25),
      context: { consent: { purposes: ["analytics", "marketing"] }, traits: { email: "ben@shop.example" } },
    },
  );
  return { ...s, t, order };
}
const spent = (a: any) => a.counts.find((c: any) => c.event === "Order Completed");

test("B279 a split gives each person their own events, orders and details, a dry one changes nothing, and nothing joins them again", async () => {
  const s = await tablet();
  const mia = s.users.mia!;
  const one = await s.by("email", "ana@shop.example");
  expect((await s.by("email", "ben@shop.example")).id).toBe(one.id);
  const ben = { identifiers: [{ type: "email", value: "ben@shop.example" }] };
  const url = `${s.path}/profiles/${one.id}`;

  const dry = await mia.post(`${url}/split`, { ...ben, dry: true });
  expect(dry.body).toEqual({ events: 2, orders: 1 });
  expect((await s.by("email", "ben@shop.example")).id).toBe(one.id);

  const r = await mia.post(`${url}/split`, ben);
  expect(r.status).toBe(200);
  const { other } = r.body;
  const [ana, his] = [await s.by("email", "ana@shop.example"), await s.by("email", "ben@shop.example")];
  expect(ana.id).toBe(one.id);
  expect(his.id).toBe(other);
  // The name he left last on the tablet goes with him, and hers comes back.
  expect(ana.traits.first_name.value).toBe("Ana");
  expect(ana.traits.city.value).toBe("Penang");
  expect(his.traits.first_name.value).toBe("Ben");
  expect(his.traits.city).toBeUndefined();
  expect(his.consent.marketing.granted).toBe(true);
  const activity = async (id: string) => (await mia.get(`${s.path}/profiles/${id}/activity`)).body;
  expect(spent(await activity(ana.id))).toMatchObject({ count: 1, value: 40 });
  expect(spent(await activity(his.id))).toMatchObject({ count: 1, value: 25 });
  expect((await activity(his.id)).recent).toHaveLength(2);

  // He is back on the tablet, which is still hers.
  await s.t.send(
    { type: "identify", traits: { email: "ben@shop.example" } },
    {
      ...s.order("T-3", 10),
      context: { consent: { purposes: ["analytics", "marketing"] }, traits: { email: "ben@shop.example" } },
    },
  );
  expect((await s.by("email", "ben@shop.example")).id).toBe(other);
  expect(spent(await activity(other))).toMatchObject({ count: 2, value: 35 });
  expect(spent(await activity(ana.id))).toMatchObject({ count: 1, value: 40 });

  // All of someone, or an identifier that isn't theirs, is no split.
  for (const identifiers of [
    [{ type: "email", value: "ben@shop.example" }],
    [{ type: "email", value: "zoe@shop.example" }],
  ])
    expect((await mia.post(`${s.path}/profiles/${other}/split`, { identifiers })).status).toBe(422);
});

test("B279 joining them again undoes a split, and what each spent adds up", async () => {
  const s = await tablet();
  const mia = s.users.mia!;
  const one = (await s.by("email", "ana@shop.example")).id;
  const { other } = (
    await mia.post(`${s.path}/profiles/${one}/split`, { identifiers: [{ type: "email", value: "ben@shop.example" }] })
  ).body;
  const joined = (await mia.post(`${s.path}/matching/join`, { a: other, b: one })).body;
  expect(joined).toEqual({ id: one, moved: [{ type: "email", value: "ben@shop.example" }] });
  await route();
  const a = (await mia.get(`${s.path}/profiles/${other}/activity`)).body;
  expect(a.id).toBe(one);
  expect(spent(a)).toMatchObject({ count: 2, value: 65 });
  expect(a.recent.map((e: any) => e.name)).toContain("Profile Merged");
});

test("B280 people who may be one are listed with why, strongest first, until someone joins them or tells them apart", async () => {
  const s = await shop();
  const mia = s.users.mia!;
  const matching = async () => (await mia.get(`${s.path}/matching`)).body;
  await s.fromApi(
    { type: "identify", userId: "cus_1", traits: { email: "zoe@shop.example", name: "Zoe Lind" } },
    {
      type: "track",
      event: "Order Completed",
      userId: "cus_1",
      properties: { order_id: "Z-1", value: 30, currency: "USD" },
    },
    // The same email on a second account.
    { type: "identify", userId: "cus_2", traits: { email: "zoe@shop.example", name: "Zoe Lind" } },
    // The same name on work and home addresses, and a namesake with another address.
    { type: "identify", userId: "cus_3", traits: { email: "omar.haddad@work.example", name: "Omar Haddad" } },
    { type: "identify", userId: "cus_4", traits: { email: "omar.haddad+news@home.example", name: "omar  haddad" } },
    { type: "identify", userId: "cus_5", traits: { email: "liwei@a.example", name: "Li Wei" } },
    { type: "identify", userId: "cus_6", traits: { email: "wei77@b.example", name: "Li Wei" } },
  );
  const m = await matching();
  expect(m.known).toBe(6);
  expect(m.alike.map((p: any) => p.why)).toEqual([
    { kind: "email", value: "zoe@shop.example" },
    { kind: "name", value: "omar haddad" },
  ]);
  const [zoe, omar] = m.alike;
  expect([zoe.a.spent, zoe.b.spent].sort()).toEqual([0, 30]);

  expect((await mia.post(`${s.path}/matching/join`, { a: zoe.a.id, b: zoe.b.id })).status).toBe(200);
  expect((await s.by("user_id", "cus_1")).id).toBe((await s.by("user_id", "cus_2")).id);
  expect((await mia.post(`${s.path}/matching/apart`, { a: omar.a.id, b: omar.b.id })).status).toBe(204);
  expect(await matching()).toMatchObject({ known: 5, apart: 1, alike: [] });
  // Even a shared account id later leaves them two.
  await s.fromApi({ type: "identify", userId: "cus_3", traits: { email: "omar.haddad+news@home.example" } });
  expect((await s.by("user_id", "cus_3")).id).not.toBe((await s.by("user_id", "cus_4")).id);
});

test("B278 each identifier names the event that first tied it to the person", async () => {
  const s = await tablet();
  const id = (await s.by("email", "ana@shop.example")).id;
  const { ties } = (await s.users.mia!.get(`${s.path}/profiles/${id}/ties`)).body;
  const of = (v: string) => ties.find((t: any) => t.value === v);
  expect(of("ben@shop.example").by).toMatchObject({ type: "identify", source: "web" });
  expect(ties.map((t: any) => t.type).sort()).toEqual(["anonymous_id", "email", "email"]);
});
