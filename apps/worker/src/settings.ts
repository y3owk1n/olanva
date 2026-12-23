import { decryptSecrets, type Config } from "@olanva/config";
import type { DestinationModule } from "@olanva/plugin-kit";
import { inWorkspace, type Db, savedConnection } from "@olanva/db";

// A destination's settings with its connection's secrets.
export async function destinationSettings(
  deps: { db: Db; secretKey: Buffer },
  ws: string,
  module: DestinationModule<any>,
  d: Config["destinations"][string],
): Promise<unknown> {
  let secrets: Record<string, string> = {};
  if (d.connection) {
    const conn = await inWorkspace(deps.db, ws, (tx) => savedConnection(tx, ws, d.connection));
    if (!conn) throw new Error(`connection ${d.connection} is missing`);
    secrets = decryptSecrets(deps.secretKey, conn.secrets);
  }
  return module.settings.parse({ ...d.settings, ...secrets });
}
