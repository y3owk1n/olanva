import { afterAll, beforeAll, expect, test } from "vitest";
import { harness, ORIGIN } from "./harness.js";

let h: Awaited<ReturnType<typeof harness>>;
beforeAll(async () => {
  h = await harness();
});
afterAll(() => h.close());

const MB = 1024 * 1024;

test("B394 a request that brings too much is refused, before it is read when nobody has signed in", async () => {
  // Without a length said, and counted as it is taken. More than a buffer or two is not asked for.
  const send = async (path: string, mb: number, headers: Record<string, string> = {}) => {
    let taken = 0;
    const body = new ReadableStream({
      pull(c) {
        if (taken === mb) return c.close();
        taken++;
        c.enqueue(new Uint8Array(MB).fill(32));
      },
    });
    const init = { method: "POST", headers: { "content-type": "application/json", ...headers }, body, duplex: "half" };
    return { status: (await h.app.request(path, init as RequestInit)).status, taken };
  };
  for (const path of ["/api/first-account", "/api/auth/sign-in/email", "/api/v1/workspaces"]) {
    const r = await send(path, 100);
    expect([path, r.status]).toEqual([path, 413]);
    expect(r.taken).toBeLessThan(6);
  }
  const said = await h.app.request("/api/first-account", {
    method: "POST",
    headers: { "content-length": String(3 * MB) },
    body: "{}",
  });
  expect(said.status).toBe(413);

  // A file of sales can be larger, from someone signed in.
  const { path, users } = await h.workspace();
  const stranger = await send(`${path}/imports/preview`, 100);
  expect(stranger.status).toBe(401);
  expect(stranger.taken).toBeLessThan(3);
  const owner = { cookie: users["owner"]!.headers["cookie"]!, origin: ORIGIN };
  expect((await send(`${path}/imports/preview`, 10, owner)).status).toBe(400);
  expect((await send(`${path}/imports/preview`, 100, owner)).status).toBe(413);
  expect((await send(`${path}/notes`, 10, owner)).status).toBe(413);
});
