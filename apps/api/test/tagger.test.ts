import { afterAll, beforeAll, expect, test } from "vitest";
import { createIngest } from "@olanva/ingest";
import { seedSource } from "@olanva/testkit";
import { harness, ORIGIN } from "./harness.js";

let h: Awaited<ReturnType<typeof harness>>;
let clock = new Date();
beforeAll(async () => {
  h = await harness(() => clock);
});
afterAll(async () => {
  await h.close();
});

const SITE = "https://shop.example";
const plan = { "Product Viewed": {}, "Lead Created": {} };
const viewed = {
  event: "Product Viewed",
  trigger: { on: "page", url: { path: { op: "prefix", value: "/p/" } } },
  properties: { name: { from: "text", selector: "h1" } },
};
const meta = { module: "meta", settings: { pixelId: "1234567890" } };

async function shop() {
  const w = await h.workspace({ mia: { role: "marketer" }, vic: { role: "viewer" } });
  const web = await seedSource(h.t.db, "browser", [SITE], w.ws, "web");
  return { ...w, web };
}
// The collector as the site's page reaches it, on the api's clock.
const collector = () => createIngest(h.t.db, { now: () => clock });
const post = (path: string, body: object, origin = SITE, secret?: string) =>
  collector().request(path, {
    method: "POST",
    headers: { origin, "content-type": "application/json", ...(secret && { authorization: `Bearer ${secret}` }) },
    body: JSON.stringify(body),
  });
const tokenOf = (url: string) => new URL(url).hash.replace("#ol-tagger=", "");

test("B167 the tagger link is for editors, on the site's own addresses, and works once within 10 minutes", async () => {
  clock = new Date();
  const { path, users } = await shop();
  expect((await users.vic!.post(`${path}/tagger`, { mode: "tag", url: `${SITE}/p/mug` })).status).toBe(403);
  const elsewhere = await users.mia!.post(`${path}/tagger`, { mode: "tag", url: "https://evil.example/p/mug" });
  expect(elsewhere.status).toBe(422);

  const r = await users.mia!.post(`${path}/tagger`, { mode: "tag", url: `${SITE}/p/mug?x=1` });
  expect(r.status).toBe(201);
  const url = new URL(r.body.url);
  expect(url.origin + url.pathname + url.search).toBe(`${SITE}/p/mug?x=1`);
  expect(new Date(r.body.expiresAt).getTime() - clock.getTime()).toBe(10 * 60_000);

  // Only from the site the link names.
  expect((await post("/v1/tagger/session", { token: tokenOf(r.body.url) }, "https://evil.example")).status).toBe(403);
  const first = await post("/v1/tagger/session", { token: tokenOf(r.body.url) });
  expect(first.status).toBe(200);
  expect(((await first.json()) as any).mode).toBe("tag");
  expect((await post("/v1/tagger/session", { token: tokenOf(r.body.url) })).status).toBe(401);

  // An unused link stops working after 10 minutes.
  const late = await users.mia!.post(`${path}/tagger`, { mode: "test", url: `${SITE}/` });
  clock = new Date(clock.getTime() + 10 * 60_000);
  expect((await post("/v1/tagger/session", { token: tokenOf(late.body.url) })).status).toBe(401);
});

test("B163 a tagger session reads the draft's rules and planned events only, until it expires, the site changes or the editor loses the role", async () => {
  clock = new Date();
  const { ws, path, users, web } = await shop();
  expect(
    (await users.mia!.put(`${path}/draft`, { config: { v: 1, plan, rules: { viewed }, destinations: { meta } } }))
      .status,
  ).toBe(200);
  const open = async () => {
    const link = await users.mia!.post(`${path}/tagger`, { mode: "test", url: `${SITE}/p/mug` });
    return ((await (await post("/v1/tagger/session", { token: tokenOf(link.body.url) })).json()) as { secret: string })
      .secret;
  };
  const secret = await open();
  const read = await post("/v1/tagger/rules", {}, SITE, secret);
  expect(read.status).toBe(200);
  const body = (await read.json()) as any;
  expect(Object.keys(body).sort()).toEqual(["console", "event", "events", "expiresAt", "mode", "rules"]);
  expect(body.rules).toEqual([{ id: "viewed", ...viewed, enabled: true }]);
  expect(body.events).toEqual(["Lead Created", "Product Viewed"]);
  expect(body.console).toBe(`${ORIGIN}/w/${ws}/tracking`);
  expect(JSON.stringify(body)).not.toContain("1234567890");

  // The draft is not published: the page's script still has no rules.
  expect(await (await collector().request(`/v1/sdk.js?k=${web.writeKey}`)).text()).not.toContain("viewed");

  expect((await post("/v1/tagger/rules", {}, SITE, "not-a-secret")).status).toBe(401);
  expect((await post("/v1/tagger/rules", {}, "https://other.example", secret)).status).toBe(403);
  clock = new Date(clock.getTime() + 10 * 60_000);
  expect((await post("/v1/tagger/rules", {}, SITE, secret)).status).toBe(401);

  clock = new Date();
  const demoted = await open();
  expect(
    (await users.owner!.put(`${path}/members`, { email: users.mia!.email, role: "viewer", approver: false })).status,
  ).toBe(200);
  expect((await post("/v1/tagger/rules", {}, SITE, demoted)).status).toBe(403);
});

test("a tagger session from one workspace cannot read another's draft on that workspace's site", async () => {
  clock = new Date();
  const a = await shop();
  const other = await h.workspace({ mia: { role: "marketer" } });
  await seedSource(h.t.db, "browser", ["https://other.example"], other.ws, "web");
  expect(
    (await other.users.mia!.put(`${other.path}/draft`, { config: { v: 1, plan, rules: { secret_rule: viewed } } }))
      .status,
  ).toBe(200);
  // A's editor cannot point a link at B's site, and A's session read from B's site is refused.
  expect((await a.users.mia!.post(`${a.path}/tagger`, { mode: "test", url: "https://other.example/" })).status).toBe(
    422,
  );
  const link = await a.users.mia!.post(`${a.path}/tagger`, { mode: "test", url: `${SITE}/` });
  expect((await post("/v1/tagger/session", { token: tokenOf(link.body.url) }, "https://other.example")).status).toBe(
    403,
  );
});
