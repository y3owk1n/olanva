import { afterAll, beforeAll, expect, test } from "vitest";
import { checkDisk } from "@olanva/worker";
import { harness } from "./harness.js";

let h: Awaited<ReturnType<typeof harness>>;
let room: { free: number; size: number; slots?: number } = { free: 100e9, size: 200e9 };
const disk = async () => room;
beforeAll(async () => {
  h = await harness(undefined, { disk });
});
afterAll(() => h.close());

test("B392 only an instance admin is told that the disk is nearly full, before anything else", async () => {
  const { path, users } = await h.workspace({ mia: { role: "marketer" } });
  const says = async (who: string) => (await users[who]!.get(`${path}/attention`)).body.items;
  expect(await says("owner")).toEqual([]);
  room = { free: 19e9, size: 200e9 };
  expect(await says("owner")).toEqual([{ kind: "disk", free: 19e9, size: 200e9 }]);
  expect(await says("mia")).toEqual([]);
  // A tenth of a small one.
  room = { free: 5e9, size: 40e9 };
  expect(await says("owner")).toEqual([]);
  // Room left, and nearly no more files it can hold.
  room = { free: 30e9, size: 40e9, slots: 0.05 };
  expect(await says("owner")).toEqual([{ kind: "disk", ...room }]);
  room = { free: 30e9, size: 40e9, slots: 0.5 };
  expect(await says("owner")).toEqual([]);
});

test("B392 the admins get one email until there was room again, and one that didn't go is tried again", async () => {
  const [ada, off] = [await h.user("ada", { admin: true }), await h.user("mel")];
  const sent: { to: string[]; subject: string; text: string }[] = [];
  let works = false;
  const mail = async (to: string[], subject: string, text: string) => {
    if (!works) throw new Error("no answer");
    sent.push({ to, subject, text });
  };
  const look = (free: number) => {
    room = { free: free * 1e9, size: 40e9 };
    return checkDisk({ db: h.t.db, now: () => new Date(), disk, mail });
  };
  await look(8);
  await expect(look(3)).rejects.toThrow("no answer");
  works = true;
  await look(3);
  // Still low, then around the limit, then low again.
  for (const free of [2.9, 4.5, 3]) await look(free);
  expect(sent).toHaveLength(1);
  expect(sent[0]!.to).toContain(ada.email);
  expect(sent[0]!.to).not.toContain(off.email);
  expect(sent[0]!.text).toContain("3.0 GB of 40.0 GB is left");
  await look(20);
  await look(3);
  expect(sent).toHaveLength(2);
});
