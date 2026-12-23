// The three demo clients, one for each demo site, in one group as an agency has them. Makes what isn't there,
// gives an older one what it lacks, and brings each up to yesterday. Stop pnpm dev first, as for seed.ts.
//
//   pnpm demos [--days 60]
//
// --empty makes the shop alone, set up and with no traffic, as pnpm dev does on its first run.
import { spawn } from "node:child_process";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { adCosts, asSystem, connect, members, shortLinks, workspaceGroups, workspaces } from "@olanva/db";
import { asc, eq, isNull, and, sql } from "drizzle-orm";
import { DEMOS, demoOf } from "./clients.ts";

const { values } = parseArgs({ options: { days: { type: "string", default: "60" }, empty: { type: "boolean" } } });
const url = process.env["DATABASE_URL"];
if (!url) throw new Error("DATABASE_URL is not set. Run pnpm demos, which reads dev.env");
const db = connect(url);

const [admin] = (
  await asSystem(db, (tx) =>
    tx.execute<{ id: string }>(sql`select id from auth."user" where role = 'admin' order by "createdAt" limit 1`),
  )
).rows;
if (!admin) throw new Error("no admin to own the demos. Run pnpm demos, which makes one");

const seed = (ws: string, ...args: string[]) =>
  new Promise<void>((ok, no) =>
    spawn(process.execPath, [fileURLToPath(new URL("./seed.ts", import.meta.url)), "--workspace", ws, ...args], {
      stdio: "inherit",
    }).on("exit", (code) => (code ? no(new Error(`seeding ${ws} failed`)) : ok())),
  );

const ids: string[] = [];
const wanted = values.empty ? DEMOS.slice(0, 1) : DEMOS;
const fill = values.empty ? ["--empty"] : ["--days", values.days];
for (const demo of wanted) {
  const had = await demoOf(db, demo);
  // One with a website and no traffic is what pnpm dev made to begin with.
  const [filled] = had
    ? await asSystem(db, (tx) =>
        tx.select({ id: adCosts.sourceId }).from(adCosts).where(eq(adCosts.workspaceId, had)).limit(1),
      )
    : [];
  if (had && !filled) {
    process.stdout.write(`${demo.name}: `);
    await seed(had, ...fill);
    ids.push(had);
    continue;
  }
  if (had) {
    process.stdout.write(`${demo.name}: `);
    await seed(had, "--add", "recent");
    const [link] = await asSystem(db, (tx) =>
      tx.select({ id: shortLinks.id }).from(shortLinks).where(eq(shortLinks.workspaceId, had)).limit(1),
    );
    if (!link) await seed(had, "--add", "features");
    ids.push(had);
    continue;
  }
  const { name, kind, buyers, currency } = demo;
  const id = await asSystem(db, async (tx) => {
    const [w] = await tx.insert(workspaces).values({ name, kind, buyers, currency }).returning({ id: workspaces.id });
    await tx.insert(members).values({ workspaceId: w!.id, userId: admin.id, role: "owner" });
    return w!.id;
  });
  process.stdout.write(`${name}: `);
  await seed(id, ...fill);
  ids.push(id);
}

// Beside each other, so Results compares them. One already in a group stays there.
if (!values.empty)
  await asSystem(db, async (tx) => {
    const NAME = "Demo clients";
    const [had] = await tx
      .select({ id: workspaceGroups.id })
      .from(workspaceGroups)
      .where(eq(workspaceGroups.name, NAME))
      .orderBy(asc(workspaceGroups.createdAt))
      .limit(1);
    const [group] = had ? [had] : await tx.insert(workspaceGroups).values({ name: NAME }).returning();
    for (const id of ids)
      await tx
        .update(workspaces)
        .set({ groupId: group!.id })
        .where(and(eq(workspaces.id, id), isNull(workspaces.groupId)));
  });
await db.$client.end();
