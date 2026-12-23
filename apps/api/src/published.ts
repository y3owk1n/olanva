import { type Config, EMPTY_CONFIG, configSchema } from "@olanva/config";
import { type Tx, configVersions } from "@olanva/db";
import { and, desc, eq } from "drizzle-orm";

// The config that is live, and any from before it.
export type Published = { version: number; config: Config };

export async function published(tx: Tx, ws: string): Promise<Published> {
  const [v] = await tx
    .select()
    .from(configVersions)
    .where(eq(configVersions.workspaceId, ws))
    .orderBy(desc(configVersions.version))
    .limit(1);
  return v ? { version: v.version, config: configSchema.parse(v.body) } : { version: 0, config: EMPTY_CONFIG };
}

export async function versionConfig(tx: Tx, ws: string, version: number): Promise<Config | undefined> {
  if (version === 0) return EMPTY_CONFIG;
  const [v] = await tx
    .select()
    .from(configVersions)
    .where(and(eq(configVersions.workspaceId, ws), eq(configVersions.version, version)));
  return v ? configSchema.parse(v.body) : undefined;
}
