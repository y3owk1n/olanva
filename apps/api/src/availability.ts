import { isNotNull } from "drizzle-orm";
import { plugins, type Tx } from "@olanva/db";
import { toolsOf } from "@olanva/plugins";
import { ApiError } from "./context.js";

// B245: the tools of plugins an admin keeps from this workspace, with their titles.
export async function keptFrom(tx: Tx, workspaceId: string): Promise<Map<string, string>> {
  const rows = await tx
    .select({ package: plugins.package, modules: plugins.modules, workspaces: plugins.workspaces })
    .from(plugins)
    .where(isNotNull(plugins.workspaces));
  return new Map(
    rows
      .filter((r) => !r.workspaces!.includes(workspaceId))
      .flatMap((r) => toolsOf(r).map((m) => [m.name, m.title] as const)),
  );
}

export const notHere = (title: string) =>
  `${title} is not turned on for this workspace. An admin turns it on under Tools`;

export async function needTool(tx: Tx, workspaceId: string, module: string): Promise<void> {
  const title = (await keptFrom(tx, workspaceId)).get(module);
  if (title) throw new ApiError(403, notHere(title));
}
