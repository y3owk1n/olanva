import { createHash, createVerify, generateKeyPairSync } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { asSystem } from "@fluxwren/db";
import { catalogue } from "@fluxwren/destinations";
import { createIngest } from "@fluxwren/ingest";
import { freshWarehouseDatabase, seedSource } from "@fluxwren/testkit";
import { evaluateAudiences, pollErasures, routeBatch, runPrivacy, runTraitQueries, syncAudiences, VersionCache } from "@fluxwren/worker";
import { harness } from "./harness.js";

vi.setConfig({ testTimeout: 30_000 });

let h: Awaited<ReturnType<typeof harness>>;
beforeAll(async () => {
  h = await harness();
});
afterAll(async () => {
  await h.close();
});

const DAY = 86_400_000;
const sha = (v: string) => createHash("sha256").update(v).digest("hex");
const consent = (...purposes: string[]) => ({ consent: { purposes, signals: { answered: true } } });
const ads = consent("analytics", "marketing");
const ago = (now: number, days: number) => new Date(now - days * DAY).toISOString();

// Bought twice or more in 90 days, not in the last 30 (prd/journeys.md).
const lapsed = { all: [{ event: "Order Completed", days: 90, count: { atLeast: 2 } }, { not: { event: "Order Completed", days: 30 } }] };

// A shop with the destinations and audiences given, and a clock the test moves.
async function shop(config: { destinations: object; audiences?: object; traitQueries?: object; rollups?: object }, connections: Record<string, { module: string; secrets: object }>, vendorFetch?: typeof fetch) {
  const w = await h.workspace({ mia: { role: "owner" }, pia: { role: "privacy" } });
  const mia = w.users.mia!;
  for (const [name, c] of Object.entries(connections)) expect((await mia.put(`${w.path}/connections/${name}`, c)).status).toBe(200);
  const publish = async (extra: object = {}) => {
    const draft = await mia.put(`${w.path}/draft`, { config: { v: 1, ...config, ...extra } });
    expect(draft.status).toBe(200);
    return mia.post(`${w.path}/publish`);
  };
  const web = await seedSource(h.t.db, "browser", ["https://shop.example"], w.ws, "web");
  const versions = new VersionCache(h.t.db);
  const clock = { now: Date.now() };
  const deps = async () => {
    await versions.refresh();
    return { db: h.t.db, versions, catalogue, now: () => new Date(clock.now), secretKey: h.secretKey, ...(vendorFetch && { fetch: vendorFetch }) };
  };
  const ingest = createIngest(h.t.db);
  const collect = async (batch: object[]) => {
    const r = await ingest.request("/v1/batch", { method: "POST", headers: { origin: "https://shop.example" }, body: JSON.stringify({ writeKey: web.writeKey, batch }) });
    expect(r.status).toBe(200);
    const d = await deps();
    while ((await routeBatch(d)) > 0);
  };
  // A signed-in shopper, their email if any, the consent they gave, and orders days ago.
  const shopper = (name: string, email: string | null, context: object, orders: number[]) => [
    { type: "identify", messageId: `${name}-id`, userId: `u-${name}`, traits: email ? { email } : {}, context },
    ...orders.map((d, i) => ({ type: "track", event: "Order Completed", messageId: `${name}-o${i}`, userId: `u-${name}`, timestamp: ago(clock.now, d), properties: { total: 20 }, context })),
  ];
  const run = async () => {
    await evaluateAudiences(await deps());
    await syncAudiences(await deps());
  };
  const audiences = async () => (await mia.get(`${w.path}/audiences`)).body.audiences;
  return { ...w, mia, publish, collect, shopper, run, audiences, clock, deps };
}

// Meta's Graph API for one ad account, as its docs describe it: the list, its users, its counts.
function fakeMeta() {
  const held = new Set<string>();
  const calls: { method: string; path: string; payload?: { schema: string[]; data: string[][] } }[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const form = new URLSearchParams(typeof init?.body === "string" ? init.body : init?.body ? String(init.body) : "");
    const token = url.searchParams.get("access_token") ?? form.get("access_token");
    if (token !== "meta-token-0123456789abcdef") return Response.json({ error: { message: "Invalid OAuth access token.", code: 190 } }, { status: 400 });
    const payload = form.get("payload") ? JSON.parse(form.get("payload")!) : undefined;
    calls.push({ method, path: url.pathname, ...(payload && { payload }) });
    if (url.pathname === "/v27.0/act_1234567" && method === "GET") return Response.json({ name: "Shop ads", tos_accepted: { custom_audience_tos: 1 } });
    if (url.pathname === "/v27.0/act_1234567/customaudiences" && method === "GET") return Response.json({ data: [] });
    if (url.pathname === "/v27.0/act_1234567/customaudiences" && method === "POST") {
      expect(Object.fromEntries(form)).toMatchObject({ name: "Lapsed buyers", subtype: "CUSTOM", customer_file_source: "USER_PROVIDED_ONLY" });
      return Response.json({ id: "6000000001" });
    }
    if (url.pathname === "/v27.0/6000000001/users") {
      expect(payload.schema).toEqual(["EMAIL", "PHONE"]);
      for (const [email] of payload.data) if (email) method === "DELETE" ? held.delete(email) : held.add(email);
      return Response.json({ audience_id: "6000000001", num_received: payload.data.length, num_invalid_entries: 0 });
    }
    if (url.pathname === "/v27.0/6000000001")
      return Response.json({ name: "Lapsed buyers", approximate_count_lower_bound: held.size, approximate_count_upper_bound: held.size, operation_status: { code: 200, description: "Normal" } });
    return Response.json({ error: { message: `unexpected ${method} ${url.pathname}` } }, { status: 404 });
  };
  return { fetch, held, calls };
}

test("B110 B111 B112 B114 B115 B116 B118 lapsed buyers sync to Meta as deltas, and leave by their window, by erasure or by withdrawing consent", async () => {
  const meta = fakeMeta();
  const s = await shop(
    {
      destinations: { ads: { module: "meta-audiences", settings: { adAccountId: "act_1234567" }, connection: "ads", purposes: ["marketing"] } },
      audiences: { lapsed: { name: "Lapsed buyers", rule: lapsed, destinations: ["ads"] } },
    },
    { ads: { module: "meta-audiences", secrets: { accessToken: "meta-token-0123456789abcdef" } } },
    meta.fetch,
  );
  await s.collect([
    ...s.shopper("jo", "jo@shop.example", ads, [40, 35]),
    ...s.shopper("bo", "bo@shop.example", ads, [40, 35, 5]),
    // In the audience, but never sent: no marketing consent (B112), or nothing to match by.
    ...s.shopper("ann", "ann@shop.example", consent("analytics"), [40, 35]),
    ...s.shopper("max", null, ads, [40, 35]),
    // Their 88-day-old order leaves the window in 3 days.
    ...s.shopper("lee", "lee@shop.example", ads, [88, 85]),
    ...s.shopper("sam", "Sam@Shop.example ", ads, [50, 45]),
    ...s.shopper("kim", "kim@shop.example", ads, [40]),
  ]);

  // B114: before it is saved, the builder's size and how many have an email or phone.
  expect((await s.mia.post(`${s.path}/audiences/size`, { rule: lapsed })).body).toEqual({ size: 5, reachable: 4 });

  // B118: a draft audience has no members and syncs nothing.
  const draft = await s.mia.put(`${s.path}/draft`, {
    config: { v: 1, destinations: { ads: { module: "meta-audiences", settings: { adAccountId: "1234567" }, connection: "ads", purposes: ["marketing"] } }, audiences: { lapsed: { name: "Lapsed buyers", rule: lapsed, destinations: ["ads"] } } },
  });
  expect(draft.status).toBe(200);
  await s.run();
  expect(await s.audiences()).toEqual([]);
  expect(meta.calls).toEqual([]);

  expect((await s.mia.post(`${s.path}/publish`)).status).toBe(200);
  await s.run();
  // B111: Meta holds the members who consented, as SHA-256 of the normalised email.
  expect([...meta.held].sort()).toEqual(["jo@shop.example", "lee@shop.example", "sam@shop.example"].map(sha).sort());
  // B115: the vendor's own figures and the time of the sync.
  const [a] = await s.audiences();
  expect(a).toMatchObject({ key: "lapsed", name: "Lapsed buyers", size: 5 });
  expect(a.destinations).toEqual([{ destination: "ads", lastSyncAt: expect.any(String), vendor: expect.objectContaining({ status: "Normal", size: "3" }), lastError: null, lastErrorAt: null }]);

  // Nothing changed, so nothing more is sent.
  const sent = meta.calls.filter((c) => c.path.endsWith("/users")).length;
  s.clock.now += 20 * 60_000;
  await s.run();
  expect(meta.calls.filter((c) => c.path.endsWith("/users")).length).toBe(sent);

  // B110: three days on, with no new event, Lee's window has passed. B116: Jo is erased, and Sam
  // withdraws marketing.
  s.clock.now += 3 * DAY;
  const asked = await s.users.pia!.post(`${s.path}/privacy/requests`, { kind: "erase", type: "email", value: "jo@shop.example" });
  expect(asked.status).toBe(202);
  await runPrivacy({ ...(await s.deps()), now: () => new Date() });
  const erasure = async () => (await s.users.pia!.get(`${s.path}/privacy/requests/${asked.body.request.id}`)).body.request.report.destinations;
  // The erasure says Meta's list still holds Jo until the next sync, then that it does not.
  expect(await erasure()).toEqual([{ destination: "ads", title: expect.any(String), status: "requested", message: expect.stringContaining("next sync") }]);
  await s.collect([{ type: "identify", messageId: "sam-no", userId: "u-sam", context: consent("analytics") }]);
  await s.run();
  expect(meta.held.size).toBe(0);
  await pollErasures(await s.deps());
  expect(await erasure()).toEqual([expect.objectContaining({ destination: "ads", status: "confirmed" })]);
  expect((await s.audiences())[0]).toMatchObject({ size: 3 });
  const removed = meta.calls.filter((c) => c.method === "DELETE").flatMap((c) => c.payload!.data.map(([e]) => e));
  expect(removed.sort()).toEqual(["jo@shop.example", "lee@shop.example", "sam@shop.example"].map(sha).sort());
  // Nothing of Jo is left here, the hashes Meta held included.
  const left = await asSystem(h.t.db, (tx) => tx.execute(sql`select count(*)::int as n from audience_sent where workspace_id = ${s.ws}`));
  expect(left.rows[0]!["n"]).toBe(0);
});

test("B116 someone who leaves while the destination is turned off is removed from the same list once it is back on", async () => {
  const meta = fakeMeta();
  const buyers = { event: "Order Completed", days: 30 };
  const dest = (enabled: boolean) => ({ ads: { module: "meta-audiences", settings: { adAccountId: "1234567" }, connection: "ads", purposes: ["marketing"], enabled } });
  const s = await shop(
    { destinations: dest(true), audiences: { lapsed: { name: "Lapsed buyers", rule: buyers, destinations: ["ads"] } } },
    { ads: { module: "meta-audiences", secrets: { accessToken: "meta-token-0123456789abcdef" } } },
    meta.fetch,
  );
  expect((await s.publish()).status).toBe(200);
  await s.collect([...s.shopper("jo", "jo@shop.example", ads, [2]), ...s.shopper("bo", "bo@shop.example", ads, [2])]);
  await s.run();
  expect(meta.held.size).toBe(2);

  expect((await s.publish({ destinations: dest(false) })).status).toBe(200);
  await s.collect([{ type: "identify", messageId: "bo-no", userId: "u-bo", context: consent("analytics") }]);
  s.clock.now += 20 * 60_000;
  await s.run();
  expect(meta.held.size).toBe(2);

  expect((await s.publish({ destinations: dest(true) })).status).toBe(200);
  s.clock.now += 20 * 60_000;
  await s.run();
  expect([...meta.held]).toEqual([sha("jo@shop.example")]);
  expect(meta.calls.filter((c) => c.method === "POST" && c.path.endsWith("/customaudiences"))).toHaveLength(1);
});

test("B116 an erased person is removed from a list that is no longer synced, before the erasure is confirmed", async () => {
  const buyers = { event: "Order Completed", days: 30 };
  const dest = (enabled: boolean) => ({ ads: { module: "meta-audiences", settings: { adAccountId: "1234567" }, connection: "ads", purposes: ["marketing"], enabled } });
  for (const off of [{ destinations: dest(false) }, { destinations: dest(true), audiences: {} }]) {
    const meta = fakeMeta();
    const s = await shop(
      { destinations: dest(true), audiences: { lapsed: { name: "Lapsed buyers", rule: buyers, destinations: ["ads"] } } },
      { ads: { module: "meta-audiences", secrets: { accessToken: "meta-token-0123456789abcdef" } } },
      meta.fetch,
    );
    expect((await s.publish()).status).toBe(200);
    await s.collect([...s.shopper("jo", "jo@shop.example", ads, [2]), ...s.shopper("bo", "bo@shop.example", ads, [2])]);
    await s.run();
    expect(meta.held.size).toBe(2);

    // Turned off, or the audience taken off the destination.
    expect((await s.publish(off)).status).toBe(200);
    const asked = await s.users.pia!.post(`${s.path}/privacy/requests`, { kind: "erase", type: "email", value: "jo@shop.example" });
    await runPrivacy({ ...(await s.deps()), now: () => new Date() });
    const erasure = async () => (await s.users.pia!.get(`${s.path}/privacy/requests/${asked.body.request.id}`)).body.request.report.destinations;
    await pollErasures(await s.deps());
    expect(await erasure()).toEqual([expect.objectContaining({ destination: "ads", status: "requested" })]);

    s.clock.now += 20 * 60_000;
    await s.run();
    expect([...meta.held]).toEqual([sha("bo@shop.example")]);
    await pollErasures(await s.deps());
    expect(await erasure()).toEqual([expect.objectContaining({ destination: "ads", status: "confirmed" })]);
  }
});

test("B117 B118 a window past the lookback, an unknown property or an audience inside itself is refused, naming why", async () => {
  const s = await shop({ destinations: {}, rollups: { "Order Completed": ["category"] } }, {});
  const tooLong = { event: "Order Completed", days: 120 };
  const size = await s.mia.post(`${s.path}/audiences/size`, { rule: tooLong });
  expect(size.status).toBe(400);
  expect(size.body.error.message).toContain("at most 90 days");
  const refused = await s.publish({
    audiences: {
      long: { name: "Long", rule: tooLong },
      shoes: { name: "Shoes", rule: { event: "Order Completed", days: 30, where: { colour: "red" } } },
      a: { name: "A", rule: { audience: "b" } },
      b: { name: "B", rule: { any: [{ audience: "a" }, { trait: "plan", op: "exists" }] } },
    },
    // With no purpose listed, every member would be sent (B112).
    destinations: { ads: { module: "meta-audiences", settings: { adAccountId: "1234567" }, connection: "ads", purposes: [] } },
  });
  expect(refused.status).toBe(422);
  expect(refused.body.error.issues).toEqual(
    expect.arrayContaining([
      { path: "audiences.long.rule.days", message: expect.stringContaining("at most 90 days") },
      { path: "audiences.shoes.rule.where.colour", message: expect.stringContaining("not a property Order Completed is counted by") },
      { path: "audiences.a.rule", message: expect.stringContaining("cannot include itself") },
      { path: "destinations.ads.purposes", message: expect.stringContaining("needs a purpose its members grant") },
    ]),
  );
  // Only the closed shape (D25).
  expect((await s.mia.put(`${s.path}/draft`, { config: { v: 1, audiences: { x: { name: "X", rule: { sql: "select 1" } } } } })).status).toBe(422);
});

test("B111 an event filtered by a promoted property, a trait comparison and another audience combine in one rule", async () => {
  const s = await shop({ destinations: {}, rollups: { "Order Completed": ["category"] } }, {});
  expect((await s.publish()).status).toBe(200);
  const order = (who: string, i: number, category: string) => ({ type: "track", event: "Order Completed", messageId: `${who}-${i}`, userId: `u-${who}`, properties: { category, total: 50 }, context: ads });
  await s.collect([
    { type: "identify", messageId: "jo-t", userId: "u-jo", traits: { email: "jo@shop.example", ltv: "250" }, context: ads },
    { type: "identify", messageId: "bo-t", userId: "u-bo", traits: { email: "bo@shop.example", ltv: "lots" }, context: ads },
    { type: "identify", messageId: "ann-t", userId: "u-ann", traits: { email: "ann@shop.example", ltv: 90 }, context: ads },
    order("jo", 1, "mugs"),
    order("bo", 1, "mugs"),
    order("ann", 1, "mugs"),
    order("ann", 2, "plates"),
    { type: "identify", messageId: "kim-t", userId: "u-kim", traits: { email: "kim@shop.example" }, context: ads },
    order("kim", 1, "plates"),
  ]);
  const mugs = { event: "Order Completed", days: 7, where: { category: "mugs" } };
  const ask = async (rule: object) => (await s.mia.post(`${s.path}/audiences/size`, { rule })).body;
  expect(await ask(mugs)).toEqual({ size: 3, reachable: 3 });
  expect(await ask({ event: "Order Completed", days: 7 })).toEqual({ size: 4, reachable: 4 });
  expect(await ask({ event: "Order Completed", days: 7, valueSum: { over: 60 } })).toEqual({ size: 1, reachable: 1 });
  // A text value that is no number fails only its own comparison.
  expect(await ask({ all: [mugs, { trait: "ltv", op: "gt", value: 100 }] })).toEqual({ size: 1, reachable: 1 });
  expect(await ask({ all: [mugs, { not: { trait: "ltv", op: "gt", value: 100 } }] })).toEqual({ size: 2, reachable: 2 });
  // Another audience of the draft, by its key.
  await s.mia.put(`${s.path}/draft`, { config: { v: 1, rollups: { "Order Completed": ["category"] }, audiences: { big: { name: "Big spenders", rule: { trait: "ltv", op: "gte", value: 90 } } } } });
  expect(await ask({ all: [mugs, { audience: "big" }] })).toEqual({ size: 2, reachable: 2 });
});

// Google's token endpoint and Data Manager, and TikTok's audience API, as their docs and SDK describe them.
function fakeGoogleAndTikTok() {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const serviceAccount = JSON.stringify({ client_email: "sync@shop.iam.gserviceaccount.com", private_key: privateKey.export({ type: "pkcs8", format: "pem" }) });
  const google: { path: string; body: any }[] = [];
  const tiktok: { path: string; fields?: Record<string, string>; file?: string; body?: any }[] = [];
  let uploads = 0;
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.host === "oauth2.googleapis.com") {
      const jwt = new URLSearchParams(String(init!.body)).get("assertion")!;
      const [head, claims, sig] = jwt.split(".");
      expect(createVerify("RSA-SHA256").update(`${head}.${claims}`).verify(publicKey, Buffer.from(sig!, "base64url"))).toBe(true);
      expect(JSON.parse(Buffer.from(claims!, "base64url").toString()).scope).toBe("https://www.googleapis.com/auth/datamanager");
      return Response.json({ access_token: "g-token", expires_in: 3600 });
    }
    if (url.host === "datamanager.googleapis.com") {
      expect(new Headers(init!.headers).get("authorization")).toBe("Bearer g-token");
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      google.push({ path: url.pathname, body });
      if (url.pathname.endsWith("/userLists") && !body) return Response.json({ userLists: [] });
      if (url.pathname.endsWith("/userLists")) return Response.json({ id: "9001", name: "accountTypes/GOOGLE_ADS/accounts/1234567890/userLists/9001", displayName: body.displayName });
      if (url.pathname.endsWith("/userLists/9001"))
        return Response.json({ id: "9001", membershipStatus: "OPEN", sizeInfo: { searchNetworkMembersCount: "0" }, ingestedUserListInfo: { contactIdInfo: { matchRatePercentage: 50 } } });
      return Response.json({ requestId: "r-1" });
    }
    if (url.host === "business-api.tiktok.com") {
      expect(new Headers(init!.headers).get("access-token")).toBe("tt-token-0123456789abcdef");
      if (init?.body instanceof FormData) {
        const f = init.body;
        const file = await (f.get("file") as Blob).text();
        tiktok.push({ path: url.pathname, fields: { advertiser_id: String(f.get("advertiser_id")), calculate_type: String(f.get("calculate_type")), file_signature: String(f.get("file_signature")) }, file });
        return Response.json({ code: 0, message: "OK", data: { file_path: `path-${++uploads}` } });
      }
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      tiktok.push({ path: url.pathname, body });
      if (url.pathname.endsWith("/create/")) return Response.json({ code: 0, message: "OK", data: { custom_audience_id: "tt-aud-1" } });
      if (url.pathname.endsWith("/get/")) return Response.json({ code: 0, message: "OK", data: { list: [{ audience_details: { is_valid: true, cover_num: 1200 } }] } });
      return Response.json({ code: 0, message: "OK", data: {} });
    }
    return new Response("unexpected", { status: 404 });
  };
  return { fetch, serviceAccount, google, tiktok };
}

test("B111 Google Customer Match takes deltas with its terms and consent, and TikTok the whole list as a file", async () => {
  const v = fakeGoogleAndTikTok();
  const s = await shop(
    {
      destinations: {
        google: { module: "google-audiences", settings: { customerId: "123-456-7890", termsAccepted: true }, connection: "google", purposes: ["marketing"] },
        tiktok: { module: "tiktok-audiences", settings: { advertiserId: "7000000001" }, connection: "tiktok", purposes: ["marketing"] },
      },
      audiences: { buyers: { name: "Buyers", rule: { event: "Order Completed", days: 30 }, destinations: ["google", "tiktok"] } },
    },
    { google: { module: "google-audiences", secrets: { serviceAccountKey: v.serviceAccount } }, tiktok: { module: "tiktok-audiences", secrets: { accessToken: "tt-token-0123456789abcdef" } } },
    v.fetch,
  );
  expect((await s.publish()).status).toBe(200);
  await s.collect([
    ...s.shopper("jo", "Jo.Smith+shop@gmail.com", ads, [1]),
    { type: "identify", messageId: "jo-phone", userId: "u-jo", traits: { phone: "+44 7700 900123" }, context: ads },
    ...s.shopper("bo", "bo@shop.example", ads, [2]),
  ]);
  await s.run();

  // Google: a list made by name, then members with Data Manager's normalising (D14).
  expect(v.google.find((c) => c.body?.displayName)?.body).toMatchObject({ displayName: "Buyers", ingestedUserListInfo: { uploadKeyTypes: ["CONTACT_ID"] } });
  const ingest = v.google.find((c) => c.path === "/v1/audienceMembers:ingest")!.body;
  expect(ingest).toMatchObject({
    destinations: [{ operatingAccount: { accountType: "GOOGLE_ADS", accountId: "1234567890" }, productDestinationId: "9001" }],
    consent: { adUserData: "CONSENT_GRANTED", adPersonalization: "CONSENT_GRANTED" },
    encoding: "HEX",
    termsOfService: { customerMatchTermsOfServiceStatus: "ACCEPTED" },
  });
  expect(ingest.audienceMembers).toEqual(
    expect.arrayContaining([
      { userData: { userIdentifiers: [{ emailAddress: sha("jo.smith+shop@gmail.com".replace(/\+.*@/, "@").replace(/\.(?=.*@)/g, "")) }, { phoneNumber: sha("+447700900123") }] } },
      { userData: { userIdentifiers: [{ emailAddress: sha("bo@shop.example") }] } },
    ]),
  );
  // TikTok: one file of hashed emails, signed by its MD5, made into a list.
  const upload = v.tiktok.find((c) => c.file !== undefined)!;
  expect(upload.fields).toEqual({ advertiser_id: "7000000001", calculate_type: "EMAIL_SHA256", file_signature: createHash("md5").update(upload.file!).digest("hex") });
  expect(upload.file!.trim().split("\n").sort()).toEqual([sha("jo.smith+shop@gmail.com"), sha("bo@shop.example")].sort());
  expect(v.tiktok.find((c) => c.path.endsWith("/create/"))!.body).toMatchObject({ advertiser_id: "7000000001", custom_audience_name: "Buyers", calculate_type: "EMAIL_SHA256", file_paths: ["path-1"] });
  const shown = (await s.audiences())[0].destinations;
  expect(shown).toEqual([
    expect.objectContaining({ destination: "google", vendor: expect.objectContaining({ status: "OPEN", matchRate: "50%" }), lastError: null }),
    expect.objectContaining({ destination: "tiktok", vendor: expect.objectContaining({ status: "valid", size: "1,200" }), lastError: null }),
  ]);

  // Bo withdraws marketing: Google removes his hash, TikTok gets the list again without him.
  s.clock.now += 20 * 60_000;
  await s.collect([{ type: "identify", messageId: "bo-no", userId: "u-bo", context: consent("analytics") }]);
  await s.run();
  expect(v.google.find((c) => c.path === "/v1/audienceMembers:remove")!.body).toMatchObject({ audienceMembers: [{ userData: { userIdentifiers: [{ emailAddress: sha("bo@shop.example") }] } }], encoding: "HEX" });
  expect(v.tiktok.filter((c) => c.file !== undefined).at(-1)!.file!.trim().split("\n")).toEqual([sha("jo.smith+shop@gmail.com")]);
  expect(v.tiktok.find((c) => c.path.endsWith("/update/"))!.body).toMatchObject({ custom_audience_id: "tt-aud-1", action: "REPLACE", file_paths: ["path-2"] });
});

test("B113 a warehouse query sets traits on the profiles it matches, read-only, and an audience uses them", async () => {
  const pg = await freshWarehouseDatabase();
  try {
    await pg.query("create table crm (email text, ltv numeric, tier text, seen timestamptz)");
    await pg.query("insert into crm values ('JO@shop.example', 120.5, 'gold', '2026-01-02T03:04:05Z'), ('nobody@shop.example', 5, 'none', null)");
    const s = await shop(
      {
        destinations: { dw: { module: "postgres", settings: { schema: "analytics" }, connection: "dw", purposes: ["analytics"] } },
        traitQueries: { ltv: { warehouse: "dw", sql: "select email, ltv, tier, seen from crm;", match: "email", every: "1d" } },
      },
      { dw: { module: "postgres", secrets: { url: pg.url } } },
    );
    expect((await s.publish()).status).toBe(200);
    await s.collect([{ type: "identify", messageId: "jo-t", userId: "u-jo", traits: { email: "jo@shop.example" }, context: ads }]);
    await runTraitQueries(await s.deps());
    const jo = (await s.mia.get(`${s.path}/profiles?email=jo@shop.example`)).body.profile;
    expect(jo.traits).toMatchObject({ ltv: { value: 120.5, source: "query:ltv" }, tier: { value: "gold" }, seen: { value: "2026-01-02T03:04:05.000Z" } });
    // Nobody unknown is made.
    expect((await s.mia.get(`${s.path}/profiles?email=nobody@shop.example`)).status).toBe(404);
    expect((await s.mia.get(`${s.path}/trait-queries`)).body.queries).toEqual([{ key: "ltv", lastRunAt: expect.any(String), rows: 2, matched: 1, lastError: null }]);
    expect((await s.mia.post(`${s.path}/audiences/size`, { rule: { trait: "ltv", op: "gt", value: 100 } })).body).toEqual({ size: 1, reachable: 1 });

    // A query that writes is refused, and the table is untouched.
    expect((await s.publish({ traitQueries: { ltv: { warehouse: "dw", sql: "delete from crm returning email", match: "email" } } })).status).toBe(200);
    s.clock.now += 2 * DAY;
    await runTraitQueries(await s.deps());
    expect((await s.mia.get(`${s.path}/trait-queries`)).body.queries[0].lastError).toMatch(/syntax error/);
    expect(await pg.query("select count(*)::int as n from crm")).toEqual([{ n: 2 }]);
  } finally {
    await pg.drop();
  }
});
