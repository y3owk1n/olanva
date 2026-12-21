import { asc } from "drizzle-orm";
import { configSchema, type Config } from "@fluxwren/config";
import { asSystem, configVersions, type Db } from "@fluxwren/db";

type Version = { version: number; publishedAt: Date; config: Config };

// Published versions per workspace, refreshed by polling (every 10 seconds in
// the worker, so a publish routes within B37's 60 seconds).
export class VersionCache {
  private byWs = new Map<string, Version[]>();

  constructor(private db: Db) {}

  async refresh(): Promise<void> {
    const rows = await asSystem(this.db, (tx) => tx.select().from(configVersions).orderBy(asc(configVersions.version)));
    const next = new Map<string, Version[]>();
    for (const r of rows) {
      const list = next.get(r.workspaceId) ?? [];
      list.push({ version: r.version, publishedAt: r.publishedAt, config: configSchema.parse(r.body) });
      next.set(r.workspaceId, list);
    }
    this.byWs = next;
  }

  // The version in force when the event was received (B37).
  at(workspaceId: string, receivedAt: Date): Version | undefined {
    const list = this.byWs.get(workspaceId) ?? [];
    let found: Version | undefined;
    for (const v of list) if (v.publishedAt.getTime() <= receivedAt.getTime()) found = v;
    return found;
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
