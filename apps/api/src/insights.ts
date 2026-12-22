import { Hono } from "hono";
import type { Tx } from "@olanva/db";
import { companies, journeys, performance, story, usual, windowOf } from "@olanva/insights";
import { ApiError, type ApiDeps, type Env } from "./context.js";
import { CURRENCY } from "./money.js";

const DAYS = [7, 30, 90];

export function timeZone(tz: string): string {
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return tz;
  } catch {
    throw new ApiError(400, `${tz} is not a time zone`);
  }
}

// D38: the numbers for one workspace, over 7, 30 or 90 days where the viewer is.
export function insightRoutes(deps: ApiDeps) {
  const w = new Hono<Env>();
  const window = async (tx: Tx, ws: string, q: Record<string, string | undefined>) => {
    const days = Number(q["days"] ?? 30);
    if (!DAYS.includes(days)) throw new ApiError(400, "days is 7, 30 or 90");
    const win = await windowOf(tx, ws, { days, tz: timeZone(q["tz"] ?? "UTC"), view: q["view"] }, deps.now().getTime());
    // B311: in another currency than its own, to be added to other workspaces' numbers.
    if (q["currency"] === undefined) return win;
    const currency = CURRENCY.safeParse(q["currency"]);
    if (!currency.success) throw new ApiError(400, "currency is a code such as USD");
    return { ...win, money: { ...win.money, currency: currency.data } };
  };
  const model = (q: Record<string, string | undefined>) => (q["model"] === "first" ? "first" : "last");
  w.get("/performance", async (c) => {
    const ws = c.get("member").workspaceId;
    const q = c.req.query();
    return c.json(await c.get("ws")(async (tx) => performance(tx, await window(tx, ws, q), model(q))));
  });
  w.get("/journeys", async (c) => {
    const ws = c.get("member").workspaceId;
    const q = c.req.query();
    const chosen = (c.req.queries("step") ?? []).map((s) => s.trim()).filter(Boolean);
    if (chosen.length > 6 || chosen.some((s) => s.length > 200) || new Set(chosen).size !== chosen.length) throw new ApiError(400, "choose up to 6 different steps");
    const out = await c.get("ws")(async (tx) => {
      const win = await window(tx, ws, q);
      return journeys(tx, win, model(q), chosen.length ? chosen : await usual(tx, win));
    });
    return c.json(out);
  });
  w.get("/companies", async (c) => c.json(await c.get("ws")(async (tx) => companies(tx, await window(tx, c.get("member").workspaceId, c.req.query()), (c.req.query("q") ?? "").slice(0, 100)))));
  w.get("/profiles/:id/story", async (c) => {
    const id = c.req.param("id");
    const found = /^[0-9a-f-]{36}$/.test(id) ? await c.get("ws")((tx) => story(tx, c.get("member").workspaceId, id)) : null;
    if (!found) throw new ApiError(404, "no such profile");
    return c.json(found);
  });
  return w;
}
