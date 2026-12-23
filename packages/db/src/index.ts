import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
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

// Runs as the connecting user, which must be able to create tables and roles.
export async function migrate(url: string): Promise<void> {
  const pool = new pg.Pool({ connectionString: url, max: 1 });
  try {
    await runMigrations(open(pool), { migrationsFolder: fileURLToPath(new URL("../migrations", import.meta.url)) });
  } finally {
    await pool.end();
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
