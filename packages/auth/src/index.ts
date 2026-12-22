import { betterAuth, type BetterAuthOptions } from "better-auth";
import { admin } from "better-auth/plugins/admin";
import { genericOAuth } from "better-auth/plugins/generic-oauth";
import { twoFactor } from "better-auth/plugins/two-factor";
import { PostgresDialect } from "kysely";
import type { Pool } from "pg";

export type AuthSettings = {
  pool: Pool;
  // OLANVA_AUTH_SECRET
  secret: string;
  // OLANVA_PUBLIC_URL
  baseURL: string;
  // The company's own sign-in, over OpenID Connect (D46).
  sso?: Sso;
  // How long someone stays signed in without coming back. A week by default.
  sessionHours?: number;
};
// signUp: someone the company lets in who has no account here gets one, in no workspace.
export type Sso = { issuer: string; clientId: string; clientSecret: string; name: string; only: boolean; signUp: boolean };
export const SSO = "sso";

// OLANVA_SSO_*. Undefined when none is set.
export function ssoFromEnv(env: Record<string, string | undefined>): Sso | undefined {
  const [issuer, clientId, clientSecret] = [env["OLANVA_SSO_ISSUER"], env["OLANVA_SSO_CLIENT_ID"], env["OLANVA_SSO_CLIENT_SECRET"]].map((v) => v?.trim() || undefined);
  if (!issuer && !clientId && !clientSecret) {
    if (env["OLANVA_SSO_ONLY"] === "true") throw new Error("OLANVA_SSO_ONLY is set, but OLANVA_SSO_ISSUER, OLANVA_SSO_CLIENT_ID and OLANVA_SSO_CLIENT_SECRET are not, so nobody could sign in");
    return undefined;
  }
  if (!issuer || !clientId || !clientSecret) throw new Error("Company sign-in needs OLANVA_SSO_ISSUER, OLANVA_SSO_CLIENT_ID and OLANVA_SSO_CLIENT_SECRET together");
  if (!URL.canParse(issuer) || !/^https:|^http:\/\/(localhost|127\.0\.0\.1)[:/]/.test(issuer)) throw new Error("OLANVA_SSO_ISSUER is the https address of your identity provider");
  return { issuer: issuer.replace(/\/$/, ""), clientId, clientSecret, name: env["OLANVA_SSO_NAME"]?.trim() || "your company", only: env["OLANVA_SSO_ONLY"] === "true", signUp: env["OLANVA_SSO_SIGN_UP"] === "true" };
}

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
    emailAndPassword: { enabled: !s.sso?.only, disableSignUp: true, minPasswordLength: 12 },
    session: { expiresIn: Math.round((s.sessionHours ?? 168) * 3600), updateAge: Math.min(86_400, Math.round(((s.sessionHours ?? 168) * 3600) / 4)) },
    // The api counts wrong tries itself, by account and by address, in the database (B297).
    rateLimit: { enabled: false },
    // An admin made every account and vouched for its email, so the company's sign-in joins the one it names.
    account: { accountLinking: { enabled: true, trustedProviders: [SSO] } },
    plugins: [
      admin(),
      // B298: a code from an authenticator app after the password.
      twoFactor({ issuer: "Olanva" }),
      ...(s.sso
        ? [
            genericOAuth({
              config: [
                {
                  providerId: SSO,
                  name: s.sso.name,
                  discoveryUrl: `${s.sso.issuer}/.well-known/openid-configuration`,
                  requireIdTokenVerification: true,
                  clientId: s.sso.clientId,
                  clientSecret: s.sso.clientSecret,
                  scopes: ["openid", "email", "profile"],
                  pkce: true,
                  disableSignUp: !s.sso.signUp,
                },
              ],
            }),
          ]
        : []),
    ],
  } satisfies BetterAuthOptions;
}

export function createAuth(s: AuthSettings) {
  return betterAuth(authOptions(s));
}

export type Auth = ReturnType<typeof createAuth>;
