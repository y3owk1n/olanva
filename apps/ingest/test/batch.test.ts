import { afterAll, beforeAll, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { asSystem, ingestQueue, shortLinkDays, shortLinks, sourceDays, sources } from "@olanva/db";
import { freshDatabase, seedSource, type TestDatabase } from "@olanva/testkit";
import { createIngest } from "../src/app.js";

let t: TestDatabase;

beforeAll(async () => {
  t = await freshDatabase();
});
afterAll(async () => {
  await t.drop();
});

function post(app: ReturnType<typeof createIngest>, body: unknown) {
  return app.request("/v1/batch", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://shop.example" },
    body: JSON.stringify(body),
  });
}

test("B1 a valid batch is queued before 200, a batch with an invalid event is rejected whole", async () => {
  const { writeKey } = await seedSource(t.db, "browser", ["https://shop.example"]);
  const app = createIngest(t.db);

  const ok = await post(app, {
    writeKey,
    batch: [
      { type: "track", event: "Order Completed", anonymousId: "a1", messageId: "m1", properties: { total: 10 } },
      { type: "identify", userId: "u1", messageId: "m2", traits: { plan: "pro" } },
    ],
  });
  expect(ok.status).toBe(200);
  const queued = await asSystem(t.db, (tx) => tx.select().from(ingestQueue));
  expect(queued.map((r) => r.eventId).sort()).toEqual(["m1", "m2"]);

  const bad = await post(app, {
    writeKey,
    batch: [
      { type: "track", event: "Product Viewed", anonymousId: "a1", messageId: "m3" },
      { type: "track", anonymousId: "a1", messageId: "m4" },
    ],
  });
  expect(bad.status).toBe(400);
  expect(await bad.json()).toMatchObject({ index: 1 });
  expect(await asSystem(t.db, (tx) => tx.$count(ingestQueue))).toBe(2);
});

test("B303 a source that sends more than its share is told when to try again, and others aren't held up", async () => {
  const [busy, calm] = [
    await seedSource(t.db, "browser", ["https://shop.example"]),
    await seedSource(t.db, "browser", ["https://shop.example"]),
  ];
  // Two a second, so twenty saved up.
  const app = createIngest(t.db, { perSource: 2 });
  const send = (writeKey: string, n: number) =>
    post(app, {
      writeKey,
      batch: Array.from({ length: n }, () => ({ type: "track", event: "Product Viewed", anonymousId: "a1" })),
    });
  expect((await send(busy.writeKey, 20)).status).toBe(200);
  const over = await send(busy.writeKey, 10);
  expect(over.status).toBe(429);
  expect(Number(over.headers.get("retry-after"))).toBeGreaterThanOrEqual(4);
  expect((await send(calm.writeKey, 10)).status).toBe(200);
  // What a page says of its own deliveries counts too.
  const receipts = Array.from({ length: 10 }, (_, i) => ({ eventId: `r${i}`, destination: "meta", outcome: "fired" }));
  expect(
    (
      await app.request("/v1/receipts", {
        method: "POST",
        headers: { origin: "https://shop.example" },
        body: JSON.stringify({ writeKey: busy.writeKey, receipts }),
      })
    ).status,
  ).toBe(429);
});

test("B315 B317 bots and the shop's own office count for nothing, and a visitor's country comes with their events", async () => {
  const web = await seedSource(t.db, "browser", ["https://shop.example"]);
  await asSystem(t.db, (tx) =>
    tx
      .update(sources)
      .set({ ignore: ["203.0.113.0/24"] })
      .where(eq(sources.writeKey, web.writeKey)),
  );
  const app = createIngest(t.db, { dropBots: true });
  const send = (id: string, agent: string, ip: string, more: Record<string, string> = {}) =>
    app.request(
      "/v1/batch",
      {
        method: "POST",
        headers: { origin: "https://shop.example", "user-agent": agent, "x-forwarded-for": ip, ...more },
        body: JSON.stringify({ writeKey: web.writeKey, batch: [{ type: "page", messageId: id, anonymousId: "a1" }] }),
      },
      { incoming: { socket: { remoteAddress: "127.0.0.1" } } },
    );
  const SAFARI =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
  // Each is told it went well, as one that is refused tries again.
  for (const [id, agent, ip, more] of [
    ["bot", "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)", "8.8.8.8", {}],
    ["office", SAFARI, "203.0.113.9", {}],
    ["kl", SAFARI, "175.139.1.1", {}],
    ["edge", SAFARI, "175.139.1.1", { "cf-ipcountry": "SG" }],
    ["home", SAFARI, "192.168.1.4", {}],
  ] as const)
    expect((await send(`c-${id}`, agent, ip, more)).status, id).toBe(200);
  const kept = await asSystem(t.db, (tx) =>
    tx
      .select({ id: ingestQueue.eventId, body: ingestQueue.body })
      .from(ingestQueue)
      .where(eq(ingestQueue.sourceId, web.sourceId)),
  );
  expect(Object.fromEntries(kept.map((r) => [r.id, (r.body as any).context.location?.country ?? null]))).toEqual({
    "c-kl": "MY",
    "c-edge": "SG",
    "c-home": null,
  });
  const [day] = await asSystem(t.db, (tx) => tx.select().from(sourceDays).where(eq(sourceDays.sourceId, web.sourceId)));
  expect(day).toMatchObject({ bots: 1, own: 1 });
});

test("B325 a short link goes on to its page with what was added to it, and counts people and not bots", async () => {
  const { workspaceId } = await seedSource(t.db, "browser", ["https://shop.example"]);
  const to = "https://shop.example/sale?utm_source=instagram&utm_medium=social&utm_campaign=may%20sale#top";
  await asSystem(t.db, (tx) =>
    tx.insert(shortLinks).values({
      workspaceId,
      code: "abcd234",
      base: "https://shop.example/_e",
      name: "May",
      to,
      createdBy: "x",
      createdAt: new Date(),
    }),
  );
  const app = createIngest(t.db, { dropBots: true });
  const open = (
    path: string,
    agent = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
  ) => app.request(path, { headers: { "user-agent": agent } });
  const plain = await open("/l/ABCD234");
  expect([plain.status, plain.headers.get("location"), plain.headers.get("cache-control")]).toEqual([
    302,
    to,
    "no-store",
  ]);
  const ad = new URL((await open("/l/abcd234?fbclid=F1&utm_source=other")).headers.get("location")!);
  expect([ad.searchParams.get("fbclid"), ad.searchParams.getAll("utm_source"), ad.hash]).toEqual([
    "F1",
    ["instagram"],
    "#top",
  ]);
  expect((await open("/l/abcd234", "facebookexternalhit/1.1")).status).toBe(302);
  expect((await open("/l/nothere")).status).toBe(404);
  expect(await asSystem(t.db, (tx) => tx.select({ clicks: shortLinkDays.clicks }).from(shortLinkDays))).toEqual([
    { clicks: 2 },
  ]);
});

test("B325 a short link goes on to a page whose address has letters of any language", async () => {
  const { workspaceId } = await seedSource(t.db, "browser", ["https://shop.example"]);
  const app = createIngest(t.db);
  for (const [i, [to, asked]] of [
    ["https://shop.example/café", "https://shop.example/caf%C3%A9"],
    ["https://shop.example/产品", "https://shop.example/%E4%BA%A7%E5%93%81"],
    ["https://shop.example/?q=مل", "https://shop.example/?q=%D9%85%D9%84"],
    ["https://商店.example/a", "https://xn--czrs0t.example/a"],
    ["https://shop.example/a b", "https://shop.example/a%20b"],
    ["https://shop.example/a?x=it's+on", "https://shop.example/a?x=it's+on"],
  ].entries()) {
    const code = `words${i + 2}`;
    await asSystem(t.db, (tx) =>
      tx.insert(shortLinks).values({
        workspaceId,
        code,
        base: "https://shop.example/_e",
        name: "x",
        to: to!,
        createdBy: "x",
        createdAt: new Date(),
      }),
    );
    const r = await app.request(`/l/${code}`);
    expect([r.status, r.headers.get("location")]).toEqual([302, asked]);
  }
});

test("B332 an email, a phone or a password in a page's address is hidden, and what a report needs of it stays", async () => {
  const { writeKey } = await seedSource(t.db, "browser", ["https://shop.example"]);
  const app = createIngest(t.db);
  const kept = async (url: string, more: object = {}) => {
    const messageId = crypto.randomUUID();
    expect(
      (
        await post(app, {
          writeKey,
          batch: [
            {
              type: "page",
              anonymousId: "a1",
              messageId,
              properties: { url, ...more },
              context: { page: { url, search: url.slice(url.indexOf("?")) } },
            },
          ],
        })
      ).status,
    ).toBe(200);
    const [row] = await asSystem(t.db, (tx) => tx.select().from(ingestQueue).where(eq(ingestQueue.eventId, messageId)));
    const b = row!.body as { properties: Record<string, unknown>; context: { page: { url: string } } };
    expect(b.properties["url"]).toBe(b.context.page.url);
    return { url: b.context.page.url, properties: b.properties };
  };
  const shop = "https://shop.example";
  const cases: [string, string][] = [
    ["/thanks?email=ada%2Bx%40mail.example&order=12", "/thanks?email=hidden&order=12"],
    ["/thanks?ref=ada@mail.example&utm_source=news&gclid=Cj0K", "/thanks?ref=hidden&utm_source=news&gclid=Cj0K"],
    ["/stop/ada.b@mail.example/yes", "/stop/hidden/yes"],
    [
      "/me?user%5Bemail%5D=ada&phone=%2B60123456789&password=s3cret",
      "/me?user%5Bemail%5D=hidden&phone=hidden&password=hidden",
    ],
    ["/?utm_medium=email&mobile=1&hotel=rex&size=42", "/?utm_medium=email&mobile=1&hotel=rex&size=42"],
    ["/@ada.b/logo@2x.png", "/@ada.b/logo@2x.png"],
  ];
  for (const [sent, stays] of cases) expect((await kept(shop + sent)).url).toBe(shop + stays);
  // Given on purpose, it is what the site meant to send.
  expect(
    (await kept(`${shop}/`, { email: "ada@mail.example", seen: `${shop}/?email=ada@mail.example` })).properties,
  ).toMatchObject({ email: "ada@mail.example", seen: `${shop}/?email=hidden` });
});

test("B335 a link testing two pages gives one person the same one each time, half of them each, and keeps what an ad added", async () => {
  const { workspaceId } = await seedSource(t.db, "browser", ["https://shop.example"]);
  await asSystem(t.db, (tx) =>
    tx.insert(shortLinks).values({
      workspaceId,
      code: "splitab",
      base: "https://shop.example/_e",
      name: "t",
      to: "https://shop.example/a?x=1",
      other: "https://lp.example/b",
      createdBy: "mia",
      createdAt: new Date(),
    }),
  );
  const app = createIngest(t.db);
  const open = async (agent: string) =>
    new URL((await app.request("/l/splitab?gclid=g1", { headers: { "user-agent": agent } })).headers.get("location")!);
  // No address to tell people apart by here, as there is no connection, so one is given.
  const from = async (ip: string) =>
    new URL(
      (
        await app.request(
          "/l/splitab?gclid=g1",
          { headers: { "user-agent": "Mozilla/5.0", "x-forwarded-for": ip } },
          { incoming: { socket: { remoteAddress: "10.0.0.1" } } },
        )
      ).headers.get("location")!,
    );
  const arms = { a: 0, b: 0 };
  for (let i = 0; i < 200; i++) {
    const ip = `203.0.113.${i}`;
    const to = await from(ip);
    const arm = to.searchParams.get("ol_test")!.split(".")[1] as "a" | "b";
    arms[arm]++;
    expect(to.searchParams.get("gclid")).toBe("g1");
    expect(`${to.origin}${to.pathname}`).toBe(arm === "a" ? "https://shop.example/a" : "https://lp.example/b");
    if (i < 20) expect((await from(ip)).href).toBe(to.href);
  }
  expect(Math.min(arms.a, arms.b)).toBeGreaterThan(60);
  expect((await open("Mozilla/5.0")).searchParams.get("ol_test")).toMatch(/^splitab\.[ab]$/);
});

test("B364 an event from a device whose clock is wrong is dated by when it was sent, and none is in the future", async () => {
  const { writeKey } = await seedSource(t.db, "browser", ["https://shop.example"]);
  const app = createIngest(t.db);
  const DAY = 86_400_000;
  const dated = async (timestamp: number, sentAt?: number) => {
    const messageId = crypto.randomUUID();
    await post(app, {
      writeKey,
      ...(sentAt && { sentAt: new Date(sentAt).toISOString() }),
      batch: [
        {
          type: "track",
          event: "Order Completed",
          anonymousId: "a1",
          messageId,
          timestamp: new Date(timestamp).toISOString(),
        },
      ],
    });
    const [row] = await asSystem(t.db, (tx) => tx.select().from(ingestQueue).where(eq(ingestQueue.eventId, messageId)));
    return (Date.now() - Date.parse((row!.body as { timestamp: string }).timestamp)) / 1000;
  };
  const now = Date.now();
  // Ten days slow, and two days fast. Each happened five minutes before it was sent.
  for (const off of [-10 * DAY, 2 * DAY]) expect(await dated(now + off - 300_000, now + off)).toBeCloseTo(300, -1);
  // A right clock is left alone, and so is an old event sent late.
  expect(await dated(now - 3 * DAY, now)).toBeCloseTo((3 * DAY) / 1000, -1);
  expect(await dated(now + DAY)).toBeLessThan(10);
});
