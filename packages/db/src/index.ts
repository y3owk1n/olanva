import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate as runMigrations } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import * as schema from "./schema.js";

export * from "./keys.js";
export * from "./privacy.js";
export * from "./schema.js";
export { schema };

function open(pool: pg.Pool) {
  return drizzle({ client: pool, schema, casing: "snake_case" });
}

export type Db = ReturnType<typeof open>;
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

// App connections run as fluxwren_app, so row-level security applies (B140).
// A startup option, so a missing role fails the connection instead of
// quietly running as the owner.
export function connect(url: string): Db {
  return open(new pg.Pool({ connectionString: url, options: "-c role=fluxwren_app" }));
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
    await tx.execute(sql`select set_config('fw.workspace_id', ${workspaceId}, true)`);
    return fn(tx);
  });
}

// For jobs that span workspaces by design: write key lookup, raw log flush, pruning.
export function asSystem<T>(db: Db, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('fw.scope', 'system', true)`);
    return fn(tx);
  });
}
