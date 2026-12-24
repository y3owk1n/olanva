import { eq, sql } from "drizzle-orm";
import { asSystem, instanceSettings, nearlyFull, wanted, type Db, type Room } from "@olanva/db";
import type { Mailer } from "./alerts.js";

const KEY = "disk-warned";
const gb = (bytes: number) => `${(bytes / 1e9).toFixed(1)} GB`;

// B392: tells the instance admins by email that the disk is nearly full, once, and again only after there was room.
export async function checkDisk(deps: {
  db: Db;
  now: () => Date;
  disk: () => Promise<Room>;
  mail?: Mailer;
  publicUrl?: string;
}): Promise<void> {
  const room = await deps.disk();
  const forget = () => asSystem(deps.db, (tx) => tx.delete(instanceSettings).where(eq(instanceSettings.key, KEY)));
  if (!nearlyFull(room)) {
    // Well past it, or a disk around the limit is told of all day.
    if (!nearlyFull(room, 1.5)) await forget();
    return;
  }
  const [first] = await asSystem(deps.db, (tx) =>
    tx
      .insert(instanceSettings)
      .values({ key: KEY, value: { free: room.free }, updatedBy: "olanva", updatedAt: deps.now() })
      .onConflictDoNothing()
      .returning(),
  );
  if (!first) return;
  const says =
    room.free < wanted(room)
      ? `The disk of your Olanva server is nearly full. ${gb(room.free)} of ${gb(room.size)} is left`
      : `The disk of your Olanva server can hold few more files, though ${gb(room.free)} of ${gb(room.size)} is left`;
  process.stderr.write(`${says}\n`);
  if (!deps.mail) return;
  const admins = await asSystem(deps.db, (tx) =>
    tx.execute<{ email: string }>(
      sql`select email from auth."user" where 'admin' = any(string_to_array(coalesce(role, ''), ',')) and not coalesce(banned, false)`,
    ),
  );
  if (!admins.rows.length) return;
  try {
    await deps.mail(
      admins.rows.map((a) => a.email),
      "Your Olanva server's disk is nearly full",
      `${says}.\n\nWhen it runs out, nothing more is collected. What to do:\nhttps://github.com/y3owk1n/olanva/blob/main/docs/operations.md#when-the-disk-fills${deps.publicUrl ? `\n\n${deps.publicUrl}` : ""}`,
    );
  } catch (err) {
    // Tried again at the next look.
    await forget();
    throw err;
  }
}
