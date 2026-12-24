import { asc, sql } from "drizzle-orm";
import { configSchema, type Config } from "@olanva/config";
import { asSystem, configVersions, type Db } from "@olanva/db";

type Version = { version: number; publishedAt: Date; config: Config };

// Published versions per workspace, refreshed by polling (every 10 seconds in
// the worker, so a publish routes within B37's 60 seconds).
export class VersionCache {
  private byWs = new Map<string, Version[]>();

  constructor(private db: Db) {}

  // One that is published never changes, so each is read and parsed once, however many there come to be.
  async refresh(): Promise<void> {
    const all = await asSystem(this.db, (tx) =>
      tx
        .select({ ws: configVersions.workspaceId, version: configVersions.version })
        .from(configVersions)
        .orderBy(asc(configVersions.version)),
    );
    const known = new Map(all.map((r) => [`${r.ws} ${r.version}`, this.get(r.ws, r.version)]));
    const fresh = all.filter((r) => !known.get(`${r.ws} ${r.version}`));
    if (fresh.length)
      for (const r of await asSystem(this.db, (tx) =>
        tx
          .select()
          .from(configVersions)
          .where(
            sql`(${configVersions.workspaceId}, ${configVersions.version}) in (select * from unnest(${sql.param(fresh.map((f) => f.ws))}::uuid[], ${sql.param(fresh.map((f) => f.version))}::int[]))`,
          ),
      ))
        known.set(`${r.workspaceId} ${r.version}`, {
          version: r.version,
          publishedAt: r.publishedAt,
          config: configSchema.parse(r.body),
        });
    const next = new Map<string, Version[]>();
    for (const r of all) {
      const v = known.get(`${r.ws} ${r.version}`);
      if (v) (next.get(r.ws) ?? next.set(r.ws, []).get(r.ws)!).push(v);
    }
    this.byWs = next;
  }

  // The version in force when the event was received (B37).
  at(workspaceId: string, receivedAt: Date): Version | undefined {
    // From the newest, which nearly every event is routed under.
    return (this.byWs.get(workspaceId) ?? []).findLast((v) => v.publishedAt.getTime() <= receivedAt.getTime());
  }

  workspaces(): string[] {
    return [...this.byWs.keys()];
  }

  latest(workspaceId: string): Version | undefined {
    return (this.byWs.get(workspaceId) ?? []).at(-1);
  }

  get(workspaceId: string, version: number): Version | undefined {
    return (this.byWs.get(workspaceId) ?? []).find((v) => v.version === version);
  }
}
