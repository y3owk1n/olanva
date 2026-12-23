import { afterAll, beforeAll, expect, test } from "vitest";
import { streamLog } from "@olanva/worker";
import { harness } from "./harness.js";

// Where the log goes, and what it got.
const got: { headers: Headers; entries: any[] }[] = [];
let up = true;
const there = (async (_: unknown, init: RequestInit) => {
  if (!up) return new Response("busy", { status: 503 });
  got.push({ headers: new Headers(init.headers), entries: JSON.parse(String(init.body)) });
  return new Response("ok");
}) as typeof fetch;
let own: Awaited<ReturnType<typeof harness>>;
beforeAll(async () => {
  own = await harness(() => new Date(), there);
});
afterAll(() => own.close());

test("B314 both logs are sent on as they are written, in order, and nothing is lost while the address is away", async () => {
  const boss = await own.user("boss", { admin: true });
  const w = await own.workspace({ eva: { role: "owner" } });
  const put = (b: object) => boss.put("/api/v1/security-log/stream", b);
  expect((await w.users.eva!.get("/api/v1/security-log/stream")).status).toBe(403);
  expect((await put({ url: "http://logs.example/in" })).status).toBe(400);
  up = false;
  expect((await put({ url: "https://logs.example/in" })).body.error.message).toMatch(/503: busy/);
  expect((await boss.get("/api/v1/security-log/stream")).body.stream).toBe(null);
  up = true;
  expect((await put({ url: "https://logs.example/in", header: "DD-API-KEY", value: "k-1" })).status).toBe(200);
  expect(got.pop()!.entries).toEqual([expect.objectContaining({ action: "log.test" })]);

  await boss.post("/api/v1/groups", { name: "Acme" });
  await w.users.eva!.put(`${w.path}/settings`, { name: "Fern" });
  let ahead = 60_000;
  const run = () =>
    streamLog({ db: own.t.db, now: () => new Date(Date.now() + ahead), secretKey: own.secretKey, fetch: there });
  up = false;
  expect(await run()).toBe(0);
  expect((await boss.get("/api/v1/security-log/stream")).body.stream).toMatchObject({
    lastError: "it answered 503: busy",
    waiting: 3,
  });
  up = true;
  ahead += 60_000;
  expect(await run()).toBe(3);
  expect(got[0]!.headers.get("dd-api-key")).toBe("k-1");
  expect(got[0]!.entries.map((e) => [e.action, e.who, e.workspace])).toEqual([
    ["log.stream", boss.email, null],
    ["group.add", boss.email, null],
    ["settings", w.users.eva!.email, "Fern"],
  ]);
  // Each once, and its key is never shown again.
  expect(await run()).toBe(0);
  expect(JSON.stringify((await boss.get("/api/v1/security-log/stream")).body)).not.toContain("k-1");
  expect((await boss.del("/api/v1/security-log/stream")).status).toBe(204);
});
