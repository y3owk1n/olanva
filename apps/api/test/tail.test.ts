import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createIngest } from "@olanva/ingest";
import { seedSource } from "@olanva/testkit";
import { Tail } from "../src/index.js";
import { harness } from "./harness.js";

let h: Awaited<ReturnType<typeof harness>>;
beforeAll(async () => {
  h = await harness();
});
afterAll(async () => {
  await h.close();
});

// Reads server-sent events. ready settles once the server is listening.
function read(res: Response, want: number) {
  let isReady!: () => void;
  const ready = new Promise<void>((r) => (isReady = r));
  const events = (async () => {
    const reader = res.body!.getReader();
    const got: any[] = [];
    let buf = "";
    while (got.length < want) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += new TextDecoder().decode(value);
      let i: number;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        if (block.includes("event: ready")) isReady();
        if (block.includes("event: event"))
          got.push(
            JSON.parse(
              block
                .split("\n")
                .find((l) => l.startsWith("data: "))!
                .slice(6),
            ),
          );
      }
    }
    await reader.cancel();
    return got;
  })();
  return { ready, events };
}

test("B12 the console tail streams accepted events of its own workspace only (B140), filtered by event", async () => {
  const mine = await h.workspace({ vic: { role: "viewer" } });
  const other = await h.workspace();
  const web = await seedSource(h.t.db, "browser", ["https://shop.example"], mine.ws, "web");
  const theirs = await seedSource(h.t.db, "browser", ["https://shop.example"], other.ws, "web");
  const ingest = createIngest(h.t.db);
  const send = (writeKey: string, event: string, id: string) =>
    ingest.request("/v1/batch", {
      method: "POST",
      headers: { origin: "https://shop.example" },
      body: JSON.stringify({ writeKey, batch: [{ type: "track", event, messageId: id, anonymousId: "a1" }] }),
    });

  const res = await h.app.request(`${mine.path}/tail?event=Order%20Completed`, { headers: mine.users.vic!.headers });
  expect(res.headers.get("content-type")).toMatch(/text\/event-stream/);
  const { ready, events } = read(res, 1);
  await ready;
  await send(theirs.writeKey, "Order Completed", "theirs");
  await send(web.writeKey, "Product Viewed", "mine-other-name");
  await send(web.writeKey, "Order Completed", "mine");
  expect((await events).map((e) => [e.ws, e.id, e.event])).toEqual([[mine.ws, "mine", "Order Completed"]]);
});

test("B398 an open live view goes on by itself after the database was away", async () => {
  const mine = await h.workspace();
  const web = await seedSource(h.t.db, "browser", ["https://shop.example"], mine.ws, "web");
  // Away as it opens, once. The next one to look isn't held to that.
  let away = true;
  const tail = new Tail({
    $client: { connect: () => (away ? Promise.reject(new Error("away")) : h.t.db.$client.connect()) },
  } as unknown as ConstructorParameters<typeof Tail>[0]);
  await expect(tail.subscribe(mine.ws, () => {})).rejects.toThrow("away");
  away = false;
  const seen: string[] = [];
  const stop = await tail.subscribe(mine.ws, (e) => seen.push(e.id));
  // Restarted under it.
  await h.t.db.transaction(async (tx) => {
    await tx.execute(sql`set local role none`);
    await tx.execute(
      sql`select pg_terminate_backend(pid) from pg_locks where locktype = 'advisory' and mode = 'ShareLock' and database = (select oid from pg_database where datname = current_database())`,
    );
  });
  const ingest = createIngest(h.t.db);
  let n = 0;
  await expect
    .poll(
      async () => {
        await ingest.request("/v1/batch", {
          method: "POST",
          headers: { origin: "https://shop.example" },
          body: JSON.stringify({
            writeKey: web.writeKey,
            batch: [{ type: "track", event: "E", messageId: `after-${n++}`, anonymousId: "a1" }],
          }),
        });
        return seen.length;
      },
      { timeout: 8_000, interval: 300 },
    )
    .toBeGreaterThan(0);
  stop();
  await tail.close();
});
