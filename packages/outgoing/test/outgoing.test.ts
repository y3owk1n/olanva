import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { outgoing, PrivateAddress } from "../src/index.js";

// Where each name leads. The rest of the machine's own names work as ever.
const LEADS: Record<string, string[]> = {
  "inside.example": ["10.1.2.3"],
  "rebound.example": ["127.0.0.1"],
  "n8n.example": ["127.0.0.1"],
  "both.example": ["169.254.169.254", "127.0.0.1"],
};
vi.mock("node:dns", async (real) => {
  const dns = await real<typeof import("node:dns")>();
  return {
    ...dns,
    lookup: (host: string, o: any, done: any) =>
      LEADS[host]
        ? done(
            null,
            LEADS[host].map((address) => ({ address, family: 4 })),
          )
        : dns.lookup(host, o, done),
  };
});

let server: Server;
let port: number;
let asked: string[];
beforeAll(async () => {
  server = createServer((req, res) => {
    asked.push(req.url!);
    if (req.url === "/away") res.writeHead(307, { location: `http://127.0.0.1:${port}/secret` });
    res.end("here");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => server.close());

test("B390 nothing typed in the console reaches the machine or the network around it, however it is written", async () => {
  asked = [];
  const { fetch } = outgoing();
  for (const host of [
    "127.0.0.1",
    "localhost",
    "2130706433",
    "0x7f.1",
    "0.0.0.0",
    "[::1]",
    "[::]",
    "[::ffff:127.0.0.1]",
    "[64:ff9b::7f00:1]",
    "[fd00::1]",
    "[fe80::1]",
    "10.0.0.1",
    "100.64.0.1",
    "169.254.169.254",
    "172.18.0.2",
    "192.168.1.1",
    "inside.example",
    "rebound.example",
    "both.example",
  ])
    await expect(fetch(`http://${host}:${port}/`, { method: "POST", body: "x" }), host).rejects.toThrow(PrivateAddress);
  await expect(fetch(`https://rebound.example:${port}/`)).rejects.toThrow(
    "rebound.example is inside the server's own network. Nothing is sent there unless OLANVA_PRIVATE_HOSTS on the server names it",
  );
  expect(asked).toEqual([]);
});

test("B390 the server can allow a name, an address, a range or all, and a redirect gets no further than that", async () => {
  asked = [];
  const { fetch } = outgoing("n8n.example, 10.0.0.0/8");
  expect(await (await fetch(`http://n8n.example:${port}/hook`)).text()).toBe("here");
  await expect(fetch(`http://n8n.example:${port}/away`, { method: "POST", body: "x" })).rejects.toThrow(PrivateAddress);
  await expect(fetch(`http://rebound.example:${port}/`)).rejects.toThrow(PrivateAddress);
  expect(asked).toEqual(["/hook", "/away"]);
  for (const allowed of ["127.0.0.1", "127.0.0.0/8", "::1/128, 127.0.0.1", "all"])
    expect((await outgoing(allowed).fetch(`http://127.0.0.1:${port}/`)).status, allowed).toBe(200);
  for (const wrong of ["http://n8n", "10.0.0.0/33", "10.0.0", "n8n 10.0.0.1"])
    expect(() => outgoing(wrong), wrong).toThrow("OLANVA_PRIVATE_HOSTS takes names, addresses and ranges");
});

test("B390 a database is held to the same", async () => {
  const reach = (s: ReturnType<ReturnType<typeof outgoing>["socket"]>, ...to: [number, string] | [string]) =>
    new Promise((done) => {
      s.once("connect", () => done("connected"));
      s.once("error", (e) => done(e.name));
      (s.connect as (...a: unknown[]) => void)(...to);
    }).finally(() => s.destroy());
  const { socket } = outgoing("n8n.example");
  expect(await reach(socket(), port, "127.0.0.1")).toBe("PrivateAddress");
  expect(await reach(socket(), port, "rebound.example")).toBe("PrivateAddress");
  expect(await reach(socket(), "/var/run/postgresql/.s.PGSQL.5432")).toBe("PrivateAddress");
  expect(await reach(socket(), port, "n8n.example")).toBe("connected");
});
