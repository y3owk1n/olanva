import { and, eq, isNull } from "drizzle-orm";
import { decryptSecrets, type Config } from "@olanva/config";
import type { DestinationModule } from "@olanva/destinations";
import { connections, inWorkspace, type Db } from "@olanva/db";

// A destination's settings with its connection's secrets.
export async function destinationSettings(
  deps: { db: Db; secretKey: Buffer },
  ws: string,
  module: DestinationModule<any>,
  d: Config["destinations"][string],
): Promise<unknown> {
  let secrets: Record<string, string> = {};
  if (d.connection) {
    const [conn] = await inWorkspace(deps.db, ws, (tx) =>
      tx
        .select()
        .from(connections)
        .where(
          and(eq(connections.workspaceId, ws), eq(connections.name, d.connection!), isNull(connections.deletedAt)),
        ),
    );
    if (!conn) throw new Error(`connection ${d.connection} is missing`);
    secrets = decryptSecrets(deps.secretKey, conn.secrets);
  }
  return module.settings.parse({ ...d.settings, ...secrets });
}
