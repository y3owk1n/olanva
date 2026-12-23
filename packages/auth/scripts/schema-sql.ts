// Prints the SQL Better Auth needs, for packages/db/migrations. Run against an empty database:
//   node scripts/schema-sql.ts postgres://...
import { getMigrations } from "better-auth/db/migration";
import pg from "pg";
import { authOptions } from "../src/index.ts";

const pool = new pg.Pool({ connectionString: process.argv[2] });
const { compileMigrations } = await getMigrations(
  authOptions({ pool, secret: "x".repeat(32), baseURL: "http://localhost" }),
);
process.stdout.write(`${await compileMigrations()}\n`);
await pool.end();
