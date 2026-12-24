import type {
  Broken,
  Colleague,
  Companies,
  EachAds,
  Heard,
  Here,
  Hour,
  Journeys,
  Performance,
  Returning,
  Visit,
  Worth,
} from "@olanva/api-types";
import { Hono } from "hono";
import type { Tx } from "@olanva/db";
import {
  breakdown,
  BY,
  colleagues,
  companies,
  eachAd,
  FACTS,
  heard,
  helped,
  here,
  journeys,
  performance,
  returning,
  story,
  times,
  usual,
  windowOf,
  worth,
  type By,
  type Only,
} from "@olanva/insights";
import { answer, ApiError, type ApiDeps, type Env } from "./context.js";
import { CURRENCY } from "./money.js";

const MOST = 366;

export function timeZone(tz: string): string {
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return tz;
  } catch {
    throw new ApiError(400, `${tz} is not a time zone`);
  }
}

// The days, the side and the filter a report is asked for.
export function windowFor(deps: ApiDeps) {
  return async (tx: Tx, ws: string, q: Record<string, string | undefined>) => {
    // B319: some days up to now, or any whole days, as far back as a year.
    const between = q["from"] || q["to"] ? { from: q["from"] ?? "", to: q["to"] ?? "" } : undefined;
    const days = between ? 1 : Number(q["days"] ?? 30);
    if (!Number.isInteger(days) || days < 1 || days > MOST) throw new ApiError(400, `days is from 1 to ${MOST}`);
    if (between) {
      const at = (d: string) => (/^\d{4}-\d{2}-\d{2}$/.test(d) ? Date.parse(`${d}T00:00:00Z`) : NaN);
      const n = (at(between.to) - at(between.from)) / 86_400_000 + 1;
      if (!(n >= 1 && n <= MOST))
        throw new ApiError(
          400,
          `from and to are days such as 2026-12-01, the first no later than the last, and at most ${MOST} days`,
        );
    }
    // B318
    const only: Only = {};
    for (const f of FACTS) if (q[f] !== undefined) only[f] = q[f]!.slice(0, 500);
    const win = await windowOf(
      tx,
      ws,
      {
        days,
        tz: timeZone(q["tz"] ?? "UTC"),
        view: q["view"],
        between,
        only,
        ...(q["against"] === "year" && { against: "year" as const }),
      },
      deps.now().getTime(),
    );
    // B311: in another currency than its own, to be added to other workspaces' numbers.
    if (q["currency"] === undefined) return win;
    const currency = CURRENCY.safeParse(q["currency"]);
    if (!currency.success) throw new ApiError(400, "currency is a code such as USD");
    return { ...win, money: { ...win.money, currency: currency.data } };
  };
}
export const model = (q: Record<string, string | undefined>) => (q["model"] === "first" ? "first" : "last");

// D38: the numbers for one workspace, over 7, 30 or 90 days where the viewer is.
export function insightRoutes(deps: ApiDeps) {
  const w = new Hono<Env>();
  const window = windowFor(deps);
  w.get("/performance", async (c) => {
    const ws = c.get("member").workspaceId;
    const q = c.req.query();
    return c.json(
      answer<Performance>(await c.get("ws")(async (tx) => performance(tx, await window(tx, ws, q), model(q)))),
    );
  });
  w.get("/journeys", async (c) => {
    const ws = c.get("member").workspaceId;
    const q = c.req.query();
    const chosen = (c.req.queries("step") ?? []).map((s) => s.trim()).filter(Boolean);
    if (chosen.length > 6 || chosen.some((s) => s.length > 200) || new Set(chosen).size !== chosen.length)
      throw new ApiError(400, "choose up to 6 different steps");
    const out = await c.get("ws")(async (tx) => {
      const win = await window(tx, ws, q);
      return journeys(tx, win, model(q), chosen.length ? chosen : await usual(tx, win));
    });
    return c.json(answer<Journeys>(out));
  });
  w.get("/breakdown", async (c) => {
    const q = c.req.query();
    if (!BY.includes(q["by"] as By)) throw new ApiError(400, `by is one of ${BY.join(", ")}`);
    return c.json(
      answer<{ currency: string | null; rows: Broken[] }>(
        await c.get("ws")(async (tx) =>
          breakdown(tx, await window(tx, c.get("member").workspaceId, q), model(q), q["by"] as By),
        ),
      ),
    );
  });
  // B382: of and platform say which campaign, as campaign is a filter.
  w.get("/campaign", async (c) => {
    const q = c.req.query();
    const { of, platform } = q;
    if (!of || !platform) throw new ApiError(400, "of is a campaign's id, and platform whose it is");
    return c.json(
      answer<EachAds>(
        await c.get("ws")(async (tx) =>
          eachAd(tx, await window(tx, c.get("member").workspaceId, q), model(q), { platform, campaign: of }),
        ),
      ),
    );
  });
  w.get("/returning", async (c) => {
    const q = c.req.query();
    return c.json(
      answer<Returning>(
        await c.get("ws")(async (tx) => returning(tx, await window(tx, c.get("member").workspaceId, q), model(q))),
      ),
    );
  });
  w.get("/helped", async (c) => {
    const q = c.req.query();
    return c.json(
      await c.get("ws")(async (tx) => helped(tx, await window(tx, c.get("member").workspaceId, q), model(q))),
    );
  });
  w.get("/worth", async (c) => {
    const q = c.req.query();
    return c.json(
      answer<Worth>(
        await c.get("ws")(async (tx) => worth(tx, await window(tx, c.get("member").workspaceId, q), model(q))),
      ),
    );
  });
  w.get("/heard", async (c) => {
    const q = c.req.query();
    return c.json(
      answer<Heard>(
        await c.get("ws")(async (tx) => heard(tx, await window(tx, c.get("member").workspaceId, q), model(q))),
      ),
    );
  });
  w.get("/times", async (c) => {
    const q = c.req.query();
    return c.json(
      answer<{ currency: string | null; hours: Hour[] }>(
        await c.get("ws")(async (tx) => times(tx, await window(tx, c.get("member").workspaceId, q), model(q))),
      ),
    );
  });
  w.get("/here", async (c) =>
    c.json(answer<Here>(await c.get("ws")((tx) => here(tx, c.get("member").workspaceId, deps.now().getTime())))),
  );
  w.get("/companies", async (c) =>
    c.json(
      answer<Companies>(
        await c.get("ws")(async (tx) =>
          companies(
            tx,
            await window(tx, c.get("member").workspaceId, c.req.query()),
            (c.req.query("q") ?? "").slice(0, 100),
            c.req.query("stage"),
          ),
        ),
      ),
    ),
  );
  w.get("/companies/people", async (c) =>
    c.json(
      answer<{ people: Colleague[] }>({
        people: await c.get("ws")(async (tx) =>
          colleagues(tx, await window(tx, c.get("member").workspaceId, c.req.query()), c.req.query("key") ?? ""),
        ),
      }),
    ),
  );
  w.get("/profiles/:id/story", async (c) => {
    const id = c.req.param("id");
    const found = /^[0-9a-f-]{36}$/.test(id)
      ? await c.get("ws")((tx) => story(tx, c.get("member").workspaceId, id))
      : null;
    if (!found) throw new ApiError(404, "no such profile");
    return c.json(answer<{ visits: Visit[]; more: boolean }>(found));
  });
  return w;
}
