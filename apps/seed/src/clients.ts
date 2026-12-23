// The clients behind the demo sites. The shop is the oldest workspace with a website, whatever its name.
import { asSystem, sources, workspaces, type Db } from "@olanva/db";
import { and, asc, eq, isNull } from "drizzle-orm";

// What the demo sites' own server sends by (shop/server.ts), apart from the traffic the seed makes.
export const FRONT_DESK = "front-desk";

export type Demo = {
  // The path its site is on.
  path: "/" | "/company" | "/school";
  name: string;
  kind: "shop" | "leads";
  buyers: "people" | "companies";
  currency: string;
};
export const DEMOS: Demo[] = [
  { path: "/", name: "Fernhollow", kind: "shop", buyers: "people", currency: "USD" },
  { path: "/company", name: "Relaywork", kind: "leads", buyers: "companies", currency: "USD" },
  { path: "/school", name: "Saltmarsh Swimming", kind: "leads", buyers: "people", currency: "GBP" },
];

export async function demoOf(db: Db, demo: Demo): Promise<string | undefined> {
  const [w] = await asSystem(db, (tx) =>
    tx
      .select({ id: workspaces.id })
      .from(workspaces)
      .innerJoin(sources, eq(sources.workspaceId, workspaces.id))
      .where(
        and(
          eq(sources.type, "browser"),
          isNull(sources.removedAt),
          demo.path === "/" ? undefined : eq(workspaces.name, demo.name),
        ),
      )
      .orderBy(asc(sources.createdAt))
      .limit(1),
  );
  return w?.id;
}
