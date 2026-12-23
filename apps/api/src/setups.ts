import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { bareSetup, setupSchema, SETUP_PARTS, withSetup, type Left, type Setup } from "@olanva/config";
import { alertRules, workspaces, type Tx } from "@olanva/db";
import { audit } from "./audit.js";
import { keptFrom } from "./availability.js";
import { body } from "./body.js";
import { answer, ApiError, need, type Actor, type ApiDeps, type Env } from "./context.js";
import { draftView, putDraft } from "./drafts.js";
import { published } from "./published.js";

export const partsIn = z.array(z.enum(SETUP_PARTS)).min(1).max(SETUP_PARTS.length).optional();

export function readSetup(raw: unknown): Setup {
  const o = raw as { olanva?: unknown; version?: unknown } | null;
  if (!o || typeof o !== "object" || o.olanva !== "setup") throw new ApiError(400, "This isn't a setup file");
  if (typeof o.version === "number" && o.version > 1)
    throw new ApiError(400, "This setup file was made by a newer Olanva. Update this one first");
  const parsed = setupSchema.safeParse(raw);
  if (parsed.success) return parsed.data;
  const i = parsed.error.issues[0]!;
  throw new ApiError(400, `This setup file can't be used: ${i.path.length ? `${i.path.join(".")}, ` : ""}${i.message}`);
}

// B292: into the draft, so nothing of it is live until someone publishes it. Alerts have no draft.
export async function useSetup(
  deps: ApiDeps,
  tx: Tx,
  ws: string,
  actor: Actor,
  setup: Setup,
  parts?: z.infer<typeof partsIn>,
): Promise<Left[]> {
  const bare = bareSetup(setup, parts);
  const view = await draftView(deps, tx, ws);
  const kept = await keptFrom(tx, ws);
  const made = withSetup(view.config, bare.setup, (m) => !!deps.catalogue[m] && !kept.has(m));
  await putDraft(deps, tx, ws, actor, made.config, view.revision);
  const left = [...bare.left, ...made.left];
  const had = new Set(
    (await tx.select({ name: alertRules.name }).from(alertRules).where(eq(alertRules.workspaceId, ws))).map(
      (a) => a.name,
    ),
  );
  const now = deps.now();
  for (const a of bare.setup.alerts) {
    const about = !a.destination || a.destination === "*" || made.config.destinations[a.destination];
    if (had.has(a.name) || !about) left.push({ item: `alerts.${a.name}`, why: about ? "here" : "tool" });
    else
      await tx
        .insert(alertRules)
        .values({ ...a, destination: a.destination ?? null, event: a.event ?? null, workspaceId: ws, createdAt: now });
  }
  await audit(tx, ws, actor, now, "setup.use", setup.name, { left });
  return left;
}

export function setupRoutes(deps: ApiDeps) {
  const w = new Hono<Env>();

  // B292: this workspace's live setup, without what is its own.
  w.get("/setup", async (c) => {
    const ws = c.get("member").workspaceId;
    const parts = partsIn.safeParse(c.req.query("parts")?.split(",").filter(Boolean));
    if (!parts.success) throw new ApiError(400, `parts are ${SETUP_PARTS.join(", ")}`);
    return c.json(
      answer<{ setup: Setup; left: Left[] }>(
        await c.get("ws")(async (tx) => {
          const [me] = await tx.select().from(workspaces).where(eq(workspaces.id, ws));
          const { config } = await published(tx, ws);
          const rules = await tx.select().from(alertRules).where(eq(alertRules.workspaceId, ws));
          // Who hears of an alert is this client's, and so is a source.
          const alerts = rules.flatMap(({ name, kind, destination, event, window, threshold, direction }) =>
            kind !== "dead" && kind !== "volume"
              ? []
              : [
                  {
                    name,
                    kind,
                    window,
                    threshold,
                    direction,
                    ...(destination && { destination }),
                    ...(event && { event }),
                  },
                ],
          );
          return bareSetup(
            { olanva: "setup", version: 1, name: me!.name, kind: me!.kind, buyers: me!.buyers, config, alerts },
            parts.data,
          );
        }),
      ),
    );
  });

  w.post("/setup", async (c) => {
    const m = c.get("member");
    need(m, "edit");
    const b = await body(c.req.raw, z.object({ setup: z.unknown(), parts: partsIn }));
    const setup = readSetup(b.setup);
    return c.json({
      left: await c.get("ws")((tx) => useSetup(deps, tx, m.workspaceId, c.get("actor"), setup, b.parts)),
    });
  });
  return w;
}
