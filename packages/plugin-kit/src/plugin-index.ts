import semver from "semver";
import { z } from "zod";

// D37: the plugin index. Each plugin has one entry file, and the api reads them compiled into
// one. The tier comes from here only, never from a package, so a lookalike can't claim one.
export const TIERS = ["built-in", "verified", "community"] as const;
export type Tier = (typeof TIERS)[number];

const name = z.string().regex(/^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/, "a package name");
const range = z.string().refine((r) => semver.validRange(r) !== null, "a semver range, such as <1.2.3");

export const indexEntrySchema = z.object({
  package: name,
  title: z.string().min(1).max(100),
  description: z.string().min(1).max(300),
  owner: z.string().min(1).max(100),
  repo: z.url(),
  tier: z.enum(TIERS),
  modules: z
    .array(
      z.object({
        kind: z.enum(["destination", "source"]),
        name: z.string().regex(/^[a-z][a-z0-9-]{1,62}$/),
        title: z.string().min(1).max(100),
        category: z.enum(["ads", "analytics", "messaging", "warehouse", "other"]).optional(),
      }),
    )
    .min(1)
    .max(20),
  // Where the newest version's file is, and its hash. Built-ins have none, as they are here already.
  latest: z.object({ version: z.string().regex(/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/), url: z.url({ protocol: /^https$/ }), integrity: z.string().regex(/^sha512-[A-Za-z0-9+/]{86}==$/, "sha512- and the file's hash in base64") }).optional(),
  // Versions that must not run, each with why (B240).
  blocked: z.array(z.object({ versions: range, reason: z.string().min(1).max(300) })).default([]),
});
export type IndexEntry = z.infer<typeof indexEntrySchema>;

export const pluginIndexSchema = z.object({ plugins: z.array(indexEntrySchema) });
export type PluginIndexFile = z.infer<typeof pluginIndexSchema>;

// Whether a version comes after another.
export const isNewer = (a: string, b: string): boolean => semver.gt(a, b);

// Why the index blocks this version, or nothing when it doesn't.
export function blockedBecause(entry: IndexEntry | undefined, version: string): string | undefined {
  return entry?.blocked.find((b) => semver.satisfies(version, b.versions, { includePrerelease: true }))?.reason;
}
