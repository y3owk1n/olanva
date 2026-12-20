import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate as runMigrations } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import * as schema from "./schema.js";

export * from "./schema.js";
export { schema };

export type Db = ReturnType<typeof connect>;

export function connect(url: string) {
  return drizzle({ client: new pg.Pool({ connectionString: url }), schema, casing: "snake_case" });
}

export async function migrate(db: Db): Promise<void> {
  const migrationsFolder = fileURLToPath(new URL("../migrations", import.meta.url));
  await runMigrations(db, { migrationsFolder });
}
