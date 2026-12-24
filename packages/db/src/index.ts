import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { migrate as runMigrations } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import * as schema from "./schema/index.js";

export * from "./connection.js";
export * from "./keys.js";
export * from "./privacy.js";
export * from "./process.js";
export * from "./schema/index.js";
export { schema };

function open(pool: pg.Pool) {
  return drizzle({ client: pool, schema, casing: "snake_case" });
}

export type Db = ReturnType<typeof open>;
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

// App connections run as olanva_app, so row-level security applies (B140).
// A startup option, so a missing role fails the connection instead of
// quietly running as the owner.
export function connect(url: string): Db {
  const max = Number(process.env["OLANVA_DB_POOL"] || 10);
  const pool = new pg.Pool({
    connectionString: url,
    options: "-c role=olanva_app",
    max: Number.isInteger(max) && max > 0 ? max : 10,
    // A database that is away is told of soon, not waited for without end.
    connectionTimeoutMillis: 10_000,
    keepAlive: true,
  });
  // A connection the database closed while it was idle, as on its restart. The pool opens another.
  pool.on("error", (err) => process.stderr.write(`a database connection was lost: ${err.message}\n`));
  return open(pool);
}

const FOLDER = fileURLToPath(new URL("../migrations", import.meta.url));
const LOCK = "select pg_advisory_lock(hashtext('olanva migrate'))";
const BUSY = "55P03";

async function refuseNewer(client: pg.Client): Promise<void> {
  const { rows } = await client.query("select 1 where to_regclass('drizzle.__drizzle_migrations') is not null");
  if (!rows.length) return;
  const last = await client.query<{ at: string | null }>(
    "select max(created_at) as at from drizzle.__drizzle_migrations",
  );
  const ours = Math.max(...readMigrationFiles({ migrationsFolder: FOLDER }).map((m) => m.folderMillis));
  if (Number(last.rows[0]!.at) > ours)
    throw new Error(
      "A newer Olanva has used this database, and this version can't. Start the newer one, or restore the backup from before that upgrade.",
    );
}

// Postgres makes a new database with a server of its own, which looks ready and then stops. So one that refuses, or
// says it is starting or stopping, gets half a minute.
async function connectSoon(url: string): Promise<pg.Client> {
  for (let left = 30; ; left--) {
    const client = new pg.Client({ connectionString: url });
    try {
      await client.connect();
      return client;
    } catch (err) {
      const { code } = err as { code?: string };
      if (!["ECONNREFUSED", "ECONNRESET", "57P03"].includes(code ?? "") || left <= 1) throw err;
      await new Promise((r) => setTimeout(r, 1_000));
    }
  }
}

// B386. Runs as the connecting user, which must be able to create tables and roles. What is new goes in as one
// transaction, so it is all there or none of it. The version before is still running meanwhile.
export async function migrate(url: string, opts: { tries?: number; waitMs?: number } = {}): Promise<void> {
  // One connection, which holds the lock until it closes, so two at once take turns.
  const client = await connectSoon(url);
  try {
    await client.query(LOCK);
    // While a change waits for a table, everyone else waits behind it. So it gives up soon and tries again.
    const wait = opts.waitMs ?? 5_000;
    await client.query(`set lock_timeout = ${wait}`);
    for (let left = opts.tries ?? 24; ; left--)
      try {
        await refuseNewer(client);
        await runMigrations(drizzle({ client }), { migrationsFolder: FOLDER });
        return;
      } catch (err) {
        const { code, cause } = err as { code?: string; cause?: { code?: string } };
        if ((cause?.code ?? code) !== BUSY || left <= 1) throw err;
        await new Promise((r) => setTimeout(r, wait));
      }
  } finally {
    await client.end();
  }
}

// Everything a request does happens inside its workspace.
export function inWorkspace<T>(db: Db, workspaceId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('ol.workspace_id', ${workspaceId}, true)`);
    return fn(tx);
  });
}

// For jobs that span workspaces by design: write key lookup, raw log flush, pruning.
export function asSystem<T>(db: Db, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('ol.scope', 'system', true)`);
    return fn(tx);
  });
}
