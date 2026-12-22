import { betterAuth, type BetterAuthOptions } from "better-auth";
import { admin } from "better-auth/plugins/admin";
import { PostgresDialect } from "kysely";
import type { Pool } from "pg";

export type AuthSettings = {
  pool: Pool;
  // OLANVA_AUTH_SECRET
  secret: string;
  // OLANVA_PUBLIC_URL
  baseURL: string;
};

// The one Better Auth setup, shared by setup, api and the CLI.
export function authOptions(s: AuthSettings) {
  return {
    appName: "Olanva",
    secret: s.secret,
    baseURL: s.baseURL,
    basePath: "/api/auth",
    trustedOrigins: [new URL(s.baseURL).origin],
    database: { dialect: new PostgresDialect({ pool: s.pool }), type: "postgres", schemaName: "auth" },
    // Users are added by an admin, never by signing up (prd/architecture.md, Accounts).
    emailAndPassword: { enabled: true, disableSignUp: true, minPasswordLength: 12 },
    plugins: [admin()],
  } satisfies BetterAuthOptions;
}

export function createAuth(s: AuthSettings) {
  return betterAuth(authOptions(s));
}

export type Auth = ReturnType<typeof createAuth>;
