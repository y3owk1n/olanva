import { sql } from "drizzle-orm";
import { SSO } from "@olanva/auth";
import { asSystem, directoryPeople } from "@olanva/db";
import type { ApiDeps } from "./context.js";
import { logged } from "./security-log.js";

export const lasts = (deps: ApiDeps) => (deps.sessionHours ?? 168) * 3_600_000;

// What the provider's token says. Better Auth has checked its signature and kept it on the account.
function claimsOf(token: string | null | undefined): Record<string, unknown> {
  try {
    return JSON.parse(Buffer.from(token!.split(".")[1]!, "base64url").toString()) as Record<string, unknown>;
  } catch {
    return {};
  }
}

// B310: as someone signs in through the company, the directory groups they are in now. access works
// out the rest from these. The provider's tokens have done their work, so they aren't kept.
export async function fromDirectory(deps: ApiDeps, email: string): Promise<void> {
  const claim = deps.sso?.groups ?? "groups";
  await asSystem(deps.db, async (tx) => {
    const [a] = (
      await tx.execute<{ user: string; token: string | null }>(
        sql`select a."userId" as user, a."idToken" as token from auth.account a join auth."user" u on u.id = a."userId" where lower(u.email) = lower(${email}) and a."providerId" = ${SSO} for update of a`,
      )
    ).rows;
    if (!a) return;
    const claims = claimsOf(a.token);
    const said = claims[claim];
    const groups = [
      ...new Set((Array.isArray(said) ? said : [said]).filter((g): g is string => typeof g === "string" && g !== "")),
    ].slice(0, 1_000);
    const until = new Date(deps.now().getTime() + lasts(deps));
    await tx
      .insert(directoryPeople)
      .values({ userId: a.user, groups, until })
      .onConflictDoUpdate({ target: directoryPeople.userId, set: { groups, until } });
    // Microsoft leaves the list out for someone in more groups than fit, and says so instead.
    if (!groups.length && (claims["_claim_names"] as Record<string, unknown> | undefined)?.[claim])
      await logged(tx, { at: deps.now(), actor: email, action: "directory.too-many" });
    await tx.execute(
      sql`update auth.account set "idToken" = null, "accessToken" = null, "refreshToken" = null where "userId" = ${a.user} and "providerId" = ${SSO}`,
    );
  });
}
