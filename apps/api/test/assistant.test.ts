import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { afterAll, beforeAll, expect, test } from "vitest";
import { harness, ORIGIN } from "./harness.js";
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
  const key = async (reports: boolean) =>
    (await s.mia.post(`${s.path}/keys`, { name: "AI", reports })).body.key as string;
  return { ...s, key };
};
const headers = (key: string) => ({ authorization: `Bearer ${key}` });

test("B326 an assistant with a key reads the reports, and is told what went wrong", async () => {
  const s = await make();
  const key = await s.key(true);
  // The official client, asking this app without a network between them.
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp`), {
      requestInit: { headers: headers(key) },
      fetch: async (url, init) => h.app.request(String(url), init as RequestInit),
    }),
  );
  const { tools } = await client.listTools();
  expect(tools.map((t) => t.name).sort()).toEqual([
    "also_helped",
    "breakdown",
    "buyer_worth",
    "goals",
    "how_they_heard",
    "journeys",
    "landing_pages",
    "notes",
    "performance",
    "returning_buyers",
    "times",
  ]);
  expect(tools.every((t) => t.annotations?.readOnlyHint)).toBe(true);
  const ask = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
    return { error: !!r.isError, text: r.content[0]!.text };
  };
  const p = await ask("performance", { days: 7 });
  expect(JSON.parse(p.text).totals).toMatchObject({ sales: 40, orders: 1 });
  expect(p.text).not.toContain("jo@shop");
  expect(JSON.parse((await ask("performance", { days: 7, only: { country: "ZZ" } })).text).totals.sales).toBe(0);
  for (const [name, args] of [
    ["breakdown", { by: "country" }],
    ["returning_buyers", {}],
    ["how_they_heard", {}],
    ["also_helped", {}],
    ["buyer_worth", {}],
    ["journeys", {}],
    ["times", {}],
    ["notes", {}],
    ["goals", {}],
    ["landing_pages", {}],
  ] as const)
    expect(await ask(name, args), name).toMatchObject({ error: false });
  expect(await ask("performance", { timezone: "Mars/One" })).toEqual({
    error: true,
    text: "Mars/One is not a time zone",
  });
  await client.close();

  // An assistant of the older kind says hello first.
  const old = await h.app.request("/mcp", {
    method: "POST",
    headers: { ...headers(key), "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "old", version: "1" } },
    }),
  });
  expect(old.status).toBe(200);
  expect(await old.text()).toContain('"protocolVersion":"2025-06-18"');
});

test("B326 a reports key opens the reports of its workspace and nothing else, whoever made it", async () => {
  const [s, other] = [await make(), await make()];
  const key = await s.key(true);
  const get = async (path: string, init: RequestInit = {}) =>
    (await h.app.request(path, { ...init, headers: { ...headers(key), "content-type": "application/json" } })).status;
  expect(await get(`/api/v1${s.path.replace("/api/v1", "")}/performance`)).toBe(200);
  for (const p of ["profiles/recent", "draft", "keys", "audit", "companies", "shares", "short-links", "sources"])
    expect(await get(`${s.path}/${p}`), p).toBe(403);
  for (const [method, p] of [
    ["POST", "keys"],
    ["POST", "notes"],
    ["PUT", "draft"],
    ["DELETE", "members/x"],
  ] as const)
    expect(await get(`${s.path}/${p}`, { method, body: "{}" }), p).toBe(403);
  for (const p of ["me", "workspaces", "overview", "accounts", "plugins"])
    expect(await get(`/api/v1/${p}`), p).toBe(403);
  expect(await get(`${other.path}/performance`)).toBe(404);
  // No key, a made-up one, or another site's page gets nothing.
  const post = (h_: Record<string, string>) => h.app.request("/mcp", { method: "POST", headers: h_, body: "{}" });
  expect([
    (await post({})).status,
    (await post(headers("fwk_made-up"))).status,
    (await post({ ...headers(key), origin: "https://evil.example" })).status,
  ]).toEqual([401, 401, 403]);
});
