import { betterAuth, type BetterAuthOptions } from "better-auth";
import { APIError } from "better-auth/api";
import { admin } from "better-auth/plugins/admin";
import { genericOAuth } from "better-auth/plugins/generic-oauth";
import { twoFactor } from "better-auth/plugins/two-factor";
import { PostgresDialect } from "kysely";
import type { Pool } from "pg";

export * from "./first.js";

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
// groups: the claim that lists their directory groups. scopes: more to ask for, as some providers
// send it only then.
export type Sso = {
  issuer: string;
  clientId: string;
  clientSecret: string;
  name: string;
  only: boolean;
  signUp: boolean;
  groups: string;
  scopes: string[];
};
export const SSO = "sso";
// How a session began, kept on it (auth.session.via).
export const COMPANY = "company";

// OLANVA_SSO_*. Undefined when none is set.
export function ssoFromEnv(env: Record<string, string | undefined>): Sso | undefined {
  const [issuer, clientId, clientSecret] = [
    env["OLANVA_SSO_ISSUER"],
    env["OLANVA_SSO_CLIENT_ID"],
    env["OLANVA_SSO_CLIENT_SECRET"],
  ].map((v) => v?.trim() || undefined);
  if (!issuer && !clientId && !clientSecret) {
    if (env["OLANVA_SSO_ONLY"] === "true")
      throw new Error(
        "OLANVA_SSO_ONLY is set, but OLANVA_SSO_ISSUER, OLANVA_SSO_CLIENT_ID and OLANVA_SSO_CLIENT_SECRET are not, so nobody could sign in",
      );
    return undefined;
  }
  if (!issuer || !clientId || !clientSecret)
    throw new Error(
      "Company sign-in needs OLANVA_SSO_ISSUER, OLANVA_SSO_CLIENT_ID and OLANVA_SSO_CLIENT_SECRET together",
    );
  if (!URL.canParse(issuer) || !/^https:|^http:\/\/(localhost|127\.0\.0\.1)[:/]/.test(issuer))
    throw new Error("OLANVA_SSO_ISSUER is the https address of your identity provider");
  // Any company's people could come in by these, and each says for itself what its people's emails are.
  if (/login\.microsoftonline\.com\/(common|organizations|consumers)\b/.test(issuer))
    throw new Error("OLANVA_SSO_ISSUER is for every company on Microsoft. Use your own, with your tenant's id in it");
  return {
    issuer: issuer.replace(/\/$/, ""),
    clientId,
    clientSecret,
    name: env["OLANVA_SSO_NAME"]?.trim() || "your company",
    only: env["OLANVA_SSO_ONLY"] === "true",
    signUp: env["OLANVA_SSO_SIGN_UP"] === "true",
    groups: env["OLANVA_SSO_GROUPS_CLAIM"]?.trim() || "groups",
    scopes: (env["OLANVA_SSO_SCOPES"] ?? "").split(/[\s,]+/).filter(Boolean),
  };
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
    session: {
      expiresIn: Math.round((s.sessionHours ?? 168) * 3600),
      updateAge: Math.min(86_400, Math.round(((s.sessionHours ?? 168) * 3600) / 4)),
      additionalFields: { via: { type: "string", required: false, input: false } },
    },
    databaseHooks: {
      session: {
        create: {
          before: async (session, ctx) =>
            ctx?.path?.includes("/callback") ? { data: { ...session, via: COMPANY } } : undefined,
        },
      },
    },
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
                  scopes: [...new Set(["openid", "email", "profile", ...s.sso.scopes])],
                  pkce: true,
                  disableSignUp: !s.sso.signUp,
                  // The account is found by this email, so one the provider says it hasn't checked can't
                  // be used to open someone else's. Some never say, and vouch for their own people.
                  mapProfileToUser: (profile) => {
                    if (profile["email_verified"] === false || profile["email_verified"] === "false")
                      throw new APIError("FORBIDDEN", { message: "email_not_verified" });
                    return {};
                  },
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
