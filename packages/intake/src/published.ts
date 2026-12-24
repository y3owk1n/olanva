import { browserParts, catalogue, connectors } from "@olanva/catalogue";
import { type Config, EMPTY_CONFIG, configSchema, consentPolicy } from "@olanva/config";
import type { Policy } from "@olanva/consent";
import { type Db, asSystem, configVersions, inWorkspace, sources } from "@olanva/db";
import { clickParams } from "@olanva/platforms";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { type Family, familiesOf } from "./sites.js";
import { Writer } from "./writer.js";

export type Source = typeof sources.$inferSelect;

export type Published = {
  config: Config;
  version: number;
  policy: Policy;
  families: Family[];
  pages: PageSource[];
  clicks: string[];
  at: number;
};

// A source whose script runs on the sites (D60).
export type PageSource = { id: string; module: string; settings: unknown };

// What everything that brings events in shares: who a write key is, and what the workspace has published. Read
// once and kept for a moment, so a busy site isn't asked for with every request.
export type Intake = {
  db: Db;
  now: () => Date;
  // How long a source and the published config are taken as unchanged.
  cacheMs: number;
  // The published config per workspace, parsed once a version so plan schemas compile once (D15).
  configs: Map<string, Published>;
  sources: Map<string, { source: Source | undefined; at: number }>;
  reading: Map<string, Promise<unknown>>;
  writer: Writer;
};
export const startIntake = (
  db: Db,
  opts: { now?: (() => Date) | undefined; cacheMs?: number | undefined } = {},
): Intake => ({
  db,
  now: opts.now ?? (() => new Date()),
  cacheMs: opts.cacheMs ?? 0,
  configs: new Map(),
  sources: new Map(),
  reading: new Map(),
  writer: new Writer(db, opts.cacheMs ?? 0),
});

// The source of a write key, known for a moment, so a busy one isn't asked for with every request. A
// change to it takes that long to count.
export async function sourceOf(deps: Intake, writeKey: string): Promise<Source | undefined> {
  // B397: a real key is far shorter, and has no \0, which Postgres can't be asked for. Anything else isn't remembered.
  if (writeKey.length > 200 || writeKey.includes("\0")) return undefined;
  const now = performance.now();
  const hit = deps.sources.get(writeKey);
  if (hit && now - hit.at < deps.cacheMs) return hit.source;
  const source = await shared(
    deps,
    `source ${writeKey}`,
    async () =>
      (
        await asSystem(deps.db, (tx) =>
          tx
            .select()
            .from(sources)
            .where(and(eq(sources.writeKey, writeKey), isNull(sources.removedAt))),
        )
      )[0],
  );
  // Made up keys never push out the real ones for long.
  if (deps.sources.size >= 10_000) deps.sources.clear();
  deps.sources.set(writeKey, { source, at: now });
  return source;
}

// The workspace's published config, or the empty one before the first publish.
export async function published(deps: Intake, workspaceId: string): Promise<Published> {
  const known = deps.configs.get(workspaceId);
  if (known && performance.now() - known.at < deps.cacheMs) return known;
  return shared(deps, `config ${workspaceId}`, () => readPublished(deps, workspaceId));
}

// Requests that miss the same thing at once ask for it once.
export function shared<T>(deps: Intake, key: string, read: () => Promise<T>): Promise<T> {
  if (!deps.cacheMs) return read();
  const on = deps.reading.get(key) as Promise<T> | undefined;
  if (on) return on;
  const mine = read().finally(() => deps.reading.delete(key));
  deps.reading.set(key, mine);
  return mine;
}

// Left off the page when its plugin isn't loaded or its settings no longer fit. An app's script beside its webhook
// is given no settings, as anyone can read what is on the page (B373).
function pageSource(s: Pick<Source, "id" | "module" | "settings">): PageSource[] {
  const module = connectors[s.module ?? ""];
  if (!module || !browserParts.has(module.name)) return [];
  if (module.kind !== "page") return [{ id: s.id, module: module.name, settings: {} }];
  try {
    const settings = module.settings.safeParse(s.settings);
    return settings.success ? [{ id: s.id, module: module.name, settings: settings.data }] : [];
  } catch {
    // A plugin that can't be asked right now (B287).
    return [];
  }
}

// The click ids kept for a workspace: every platform's, and those of the tools it sends to, as a plugin's may be
// one no other tool knows (B381).
const clicksFor = (config: Config): string[] => [
  ...new Set([
    ...clickParams,
    ...Object.values(config.destinations).flatMap((d) =>
      d.enabled ? (catalogue[d.module]?.match?.clickIds ?? []) : [],
    ),
  ]),
];

async function readPublished(deps: Intake, workspaceId: string): Promise<Published> {
  return inWorkspace(deps.db, workspaceId, async (tx) => {
    const where = eq(configVersions.workspaceId, workspaceId);
    const [v] = await tx
      .select({ version: configVersions.version })
      .from(configVersions)
      .where(where)
      .orderBy(desc(configVersions.version))
      .limit(1);
    const version = v?.version ?? 0;
    const all = await tx
      .select({
        id: sources.id,
        type: sources.type,
        origins: sources.origins,
        module: sources.module,
        settings: sources.settings,
        pausedAt: sources.pausedAt,
      })
      .from(sources)
      .where(
        and(
          eq(sources.workspaceId, workspaceId),
          isNull(sources.removedAt),
          inArray(sources.type, ["browser", "connector"]),
        ),
      )
      .orderBy(sources.id);
    const families = familiesOf(all.flatMap((s) => (s.type === "browser" ? s.origins : [])));
    const pages = all.filter((s) => !s.pausedAt).flatMap(pageSource);
    const hit = deps.configs.get(workspaceId);
    if (hit?.version === version) {
      Object.assign(hit, { families, pages, clicks: clicksFor(hit.config), at: performance.now() });
      return hit;
    }
    const [row] = version
      ? await tx
          .select({ body: configVersions.body })
          .from(configVersions)
          .where(sql`${where} and ${configVersions.version} = ${version}`)
      : [];
    const config = row ? configSchema.parse(row.body) : EMPTY_CONFIG;
    const out = {
      config,
      version,
      policy: consentPolicy(config),
      families,
      pages,
      clicks: clicksFor(config),
      at: performance.now(),
    };
    deps.configs.set(workspaceId, out);
    return out;
  });
}
