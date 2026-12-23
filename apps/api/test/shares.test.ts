import { afterAll, beforeAll, expect, test } from "vitest";
import { asSystem, shares } from "@olanva/db";
import { harness } from "./harness.js";
import { ads, shop } from "./shop.js";

let h: Awaited<ReturnType<typeof harness>>;
beforeAll(async () => {
  h = await harness();
});
afterAll(() => h.close());

const make = async () => {
  const s = await shop(h, { destinations: {} }, {});
  expect((await s.publish({ plan: { "*": { unplanned: "allow" } } })).status).toBe(200);
  await s.collect([
    { type: "identify", messageId: `i-${s.ws}`, userId: "u1", traits: { email: "jo@shop.example" }, context: ads },
    {
      type: "track",
      event: "Order Completed",
      messageId: `o-${s.ws}`,
      userId: "u1",
      context: ads,
      properties: { order_id: `o-${s.ws}`, value: 40, currency: "USD" },
    },
  ]);
  return s;
};

test("B322 a note is kept on its day, seen by whoever sees the numbers, and changed by whoever may edit", async () => {
  const s = await make();
  const vic = (await h.workspace({ vic: { role: "viewer" } })).users.vic!;
  expect((await s.mia.post(`${s.path}/notes`, { day: "2026-12-01", text: "Sale started" })).status).toBe(201);
  expect((await s.mia.post(`${s.path}/notes`, { day: "soon", text: "x" })).status).toBe(400);
  const { notes } = (await s.mia.get(`${s.path}/notes?from=2026-11-01`)).body;
  expect(notes).toEqual([expect.objectContaining({ day: "2026-12-01", text: "Sale started", by: s.mia.email })]);
  expect((await s.mia.get(`${s.path}/notes?from=2026-12-02`)).body.notes).toEqual([]);
  expect((await vic.get(`${s.path}/notes`)).status).toBe(404);
  expect((await s.users.pia!.post(`${s.path}/notes`, { day: "2026-12-01", text: "x" })).status).toBe(403);
  expect((await s.mia.del(`${s.path}/notes/${notes[0].id}`)).status).toBe(204);
  expect((await s.mia.get(`${s.path}/notes`)).body.notes).toEqual([]);
});

test("B323 a client's link shows the numbers and notes to anyone who has it, nothing else, and stops when turned off or over", async () => {
  const [s, other] = [await make(), await make()];
  await s.mia.post(`${s.path}/notes`, { day: "2026-12-01", text: "Sale started" });
  expect(
    (
      await s.mia.post(`${s.path}/spend/one`, {
        platform: "other",
        campaign: "Podcast",
        amount: "60",
        currency: "USD",
        period: { from: new Date().toISOString().slice(0, 10), to: new Date().toISOString().slice(0, 10) },
      })
    ).status,
  ).toBeLessThan(300);
  const link = async (b: object) =>
    new URL((await s.mia.post(`${s.path}/shares`, b)).body.url).pathname.replace("/s/", "/api/v1/share/");
  const [plain, full] = [await link({ name: "Acme" }), await link({ name: "Acme finance", spend: true })];
  // Asked with no session at all.
  const open = async (path: string) => {
    const r = await h.app.request(path);
    return { status: r.status, body: (await r.json().catch(() => null)) as any };
  };
  expect((await open(`${plain}/`)).body).toMatchObject({ kind: "shop", spend: false });
  const p = (await open(`${plain}/performance?days=7`)).body;
  expect([p.totals.sales, p.totals.orders]).toEqual([40, 1]);
  expect(JSON.stringify(p)).not.toMatch(/Podcast|jo@shop|"spend":(?!0|null)/);
  expect((await open(`${full}/performance?days=7`)).body.totals.spend).toBe(60);
  expect((await open(`${plain}/notes`)).body.notes).toHaveLength(1);
  expect((await open(`${plain}/breakdown?by=page&days=7`)).status).toBe(200);
  for (const x of [
    "companies?days=7",
    "profiles/recent",
    "here",
    "journeys?days=7",
    "events",
    "draft",
    "performance/x",
    "shares",
    "profiles/00000000-0000-4000-8000-000000000001/story",
  ])
    expect((await open(`${plain}/${x}`)).status, x).toBe(404);
  expect((await h.app.request(`${plain}/notes`, { method: "POST", body: "{}" })).status).toBe(404);
  // It is one workspace's, and only its editors see or end it.
  expect((await other.mia.get(`${other.path}/shares`)).body.shares).toEqual([]);
  expect((await s.users.pia!.get(`${s.path}/shares`)).status).toBe(403);
  const list = (await s.mia.get(`${s.path}/shares`)).body.shares;
  expect(list.map((x: any) => [x.name, x.seenAt !== null, x.over])).toEqual([
    ["Acme finance", true, false],
    ["Acme", true, false],
  ]);
  expect((await other.mia.del(`${other.path}/shares/${list[1].id}`)).status).toBe(204);
  expect((await open(`${plain}/`)).status).toBe(200);
  expect((await s.mia.del(`${s.path}/shares/${list[1].id}`)).status).toBe(204);
  expect((await open(`${plain}/performance?days=7`)).status).toBe(404);
  await asSystem(h.t.db, (tx) => tx.update(shares).set({ until: new Date(Date.now() - 1000) }));
  expect((await open(`${full}/`)).status).toBe(404);
  expect((await open("/api/v1/share/made-up/performance")).status).toBe(404);
});

test("B325 a short link is made on the site's own address, moved by editors only, and is one workspace's", async () => {
  const [s, other] = [await make(), await make()];
  const to = "https://shop.example/sale?utm_source=print";
  const made = await s.mia.post(`${s.path}/short-links`, { name: "Poster", to });
  expect(made.status).toBe(201);
  expect(made.body.url).toMatch(/^https:\/\/shop\.example\/_e\/l\/[a-z2-9]{7}$/);
  expect((await s.mia.post(`${s.path}/short-links`, { name: "x", to: "javascript:alert(1)" })).status).toBe(400);
  expect((await s.users.pia!.post(`${s.path}/short-links`, { name: "x", to })).status).toBe(403);
  expect(
    (await other.mia.patch(`${other.path}/short-links/${made.body.id}`, { to: "https://evil.example/" })).status,
  ).toBe(404);
  expect((await s.mia.patch(`${s.path}/short-links/${made.body.id}`, { to: "https://shop.example/new" })).status).toBe(
    200,
  );
  expect((await s.mia.get(`${s.path}/short-links`)).body.links).toEqual([
    expect.objectContaining({ url: made.body.url, to: "https://shop.example/new", clicks: 0, recent: 0 }),
  ]);
  expect((await other.mia.get(`${other.path}/short-links`)).body.links).toEqual([]);
  expect((await s.mia.del(`${s.path}/short-links/${made.body.id}`)).status).toBe(204);
  expect((await s.mia.get(`${s.path}/short-links`)).body.links).toEqual([]);
});
