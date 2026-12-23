import { z } from "zod";
import type {
  DestinationModule,
  Hook,
  Manifest,
  Page,
  Plugin,
  PullInput,
  SendContext,
  SourceModule,
} from "@olanva/plugin-kit";
import { ANSWERS, destinationShape, sourceShape } from "./shapes.js";
import { pack, type Box, type Kind, type Outside } from "./box.js";

// A sealed plugin's modules as the rest of Olanva knows them (D42). Each function asks the box.

type Parts = { has: readonly string[] };
type Fields = z.infer<typeof destinationShape>["fields"];
const describedShape = z.object({
  destinations: z.array(destinationShape).max(20),
  sources: z.array(sourceShape).max(20),
});
type Read = { ok: true; data: unknown } | { ok: false; issues: { path: (string | number)[]; message: string }[] };
type Spec = Manifest["modules"][number];

// Every other function answers with a promise.
const AT_ONCE = new Set([
  "filter",
  "skip",
  "map",
  "validate",
  "csp",
  "audience.traits",
  "app.write",
  "app.only",
  "verify",
  "greet",
  "hook",
]);

export function remotePlugin(box: Box, manifest: Manifest): Plugin {
  const said = describedShape.safeParse(box.sync("__describe"));
  if (!said.success) {
    const i = said.error.issues[0]!;
    throw new Error(`what it says of itself can't be used (${i.path.join(".")}: ${i.message})`);
  }
  const d = said.data;
  const spec = (kind: Spec["kind"], name: unknown) => manifest.modules.find((m) => m.kind === kind && m.name === name);
  return {
    destinations: d.destinations.map((m) => {
      const name = String(m.plain["name"]);
      if (m.warehouse || m.plain.category === "warehouse")
        throw new Error(`${name} is a warehouse, which a plugin can't add`);
      const on = at(box, "destinations", name, spec("destination", name));
      return {
        ...m.plain,
        settings: settings(box, "destinations", name, m, spec("destination", name)),
        errors: m.errors.map((e, i) => ({ ...e, match: { test: (text: string) => known(box, name, i, text) } })),
        ...functions(on, "", m),
        ...(m.server && { server: { ...m.server.plain, ...functions(on, "server.", m.server) } }),
        ...(m.audience && { audience: { ...m.audience.plain, ...functions(on, "audience.", m.audience) } }),
        ...(m.app && { app: functions(on, "app.", m.app) }),
      } as unknown as DestinationModule<any>;
    }),
    sources: d.sources.map((m) => {
      const name = String(m.plain["name"]);
      const on = at(box, "sources", name, spec("source", name));
      return {
        ...m.plain,
        settings: settings(box, "sources", name, m, spec("source", name)),
        ...functions(on, "", m),
        ...(m.plain["kind"] === "pull" && { pull: pages(box, name, spec("source", name)) }),
      } as unknown as SourceModule<any>;
    }),
  };
}

function known(box: Box, name: string, i: number, text: string): boolean {
  try {
    return box.sync("__error", name, String(i), String(text).slice(0, 2_000)) === true;
  } catch {
    return false;
  }
}

// An answer as its function gives it, or a reason it can't be used.
function answered(path: string, v: unknown): unknown {
  const shape = ANSWERS[path];
  if (!shape) return v;
  const r = shape.safeParse(v ?? undefined);
  if (r.success) return r.data;
  const i = r.error.issues[0]!;
  throw new Error(`its ${path} gave something that can't be used (${i.path.join(".")}: ${i.message})`);
}

type Ask = { now(path: string, args: unknown[]): unknown; later(path: string, args: unknown[]): Promise<unknown> };

function at(box: Box, kind: Kind, name: string, spec: Spec | undefined): Ask {
  return {
    now: (path, args) => {
      const v = (box.sync("__sync", kind, name, path, pack(args)) as { v?: unknown } | null)?.v;
      return answered(path, path === "filter" ? !!v : v);
    },
    later: async (path, args) => {
      // A source's input holds its own fetch and time. A destination's come last, as its context.
      const last = args.at(-1) as SendContext & { settings?: unknown };
      const source = path === "costs" || path === "adCosts" || path === "campaignOf";
      const out: Outside = {
        fetch: last.fetch,
        now: source ? () => new Date() : last.now,
        ...(last.signal && { signal: last.signal }),
        hosts: ownHosts(spec, source ? last.settings : args.at(-2)),
      };
      const sent = source
        ? [...args.slice(0, -1), withoutFetch(last)]
        : [...args.slice(0, -1), { $context: { at: last.now().getTime(), ...(last.test && { test: last.test }) } }];
      return answered(path, await box.async(kind, name, path, sent, out));
    },
  };
}
const withoutFetch = <T extends { fetch: unknown }>({ fetch: _, ...rest }: T) => rest;

function functions(on: Ask, under: string, parts: Parts): Record<string, unknown> {
  return Object.fromEntries(
    parts.has
      .filter((k) => k !== "pull")
      .map((k) => {
        const path = under + k;
        if (path === "verify" || path === "hook")
          return [
            k,
            (h: Hook, ...rest: unknown[]) =>
              on.now(path, [{ headers: h.headers ?? {}, raw: h.raw, body: h.body }, ...rest]),
          ];
        return [k, (...args: unknown[]) => (AT_ONCE.has(path) ? on.now(path, args) : on.later(path, args))];
      }),
  );
}

let streams = 0;
const pages = (box: Box, name: string, spec: Spec | undefined) =>
  async function* (input: PullInput<unknown>): AsyncGenerator<Page> {
    const own = { ...withoutFetch(input), $stream: ++streams };
    const stream = box.stream();
    const out: Outside = {
      fetch: input.fetch,
      now: () => new Date(),
      stream: stream.signal,
      hosts: ownHosts(spec, input.settings),
    };
    let done = false;
    try {
      for (;;) {
        const r = answered("pull", await box.async("sources", name, "pull", [own], out)) as {
          done?: boolean;
          value?: Page;
        };
        if ((done = !!r.done) || !r.value) return;
        yield r.value;
      }
    } finally {
      if (!done) await box.async("sources", name, "pull", [{ ...own, $end: true }], out).catch(() => undefined);
      stream.end();
    }
  };

// The hosts a person gave in the settings a plugin named, such as their own server's address.
function ownHosts(spec: Spec | undefined, given: unknown): string[] {
  const s = (given ?? {}) as Record<string, unknown>;
  return (spec?.hostSettings ?? []).flatMap((k) => {
    const v = typeof s[k] === "string" ? s[k].trim() : "";
    const url = v.includes("://") ? v : `https://${v}`;
    return v && URL.canParse(url) ? [new URL(url).hostname] : [];
  });
}

// Its settings as zod, each field read in the box and shown as the plugin wrote it.
function settings(box: Box, kind: Kind, name: string, m: { fields: Fields; refined: boolean }, spec: Spec | undefined) {
  const read = (r: Read, ctx: z.core.$RefinementCtx) => {
    if (r.ok) return r.data;
    for (const i of r.issues) ctx.addIssue({ code: "custom", message: i.message, path: i.path });
    return z.NEVER;
  };
  const shape = Object.fromEntries(
    Object.entries(m.fields).map(([key, f]) => {
      // An address of the person's own stays as they typed it, or it would be the plugin's to choose.
      const own = spec?.hostSettings?.includes(key);
      const field = z.any().transform((v, ctx) => {
        const got = read(box.sync("__field", kind, name, key, pack({ v })) as Read, ctx);
        return own && got !== z.NEVER ? v : got;
      });
      const { $schema: _, ...json } = f.json;
      // Filled in for someone, it would count as an address they gave.
      if (own) delete json["default"];
      // One with a default is always there once read, though it may be left out.
      for (const [k, value] of Object.entries({
        optin: f.optional ? "optional" : undefined,
        optout: f.optional && !f.fallback ? "optional" : undefined,
        toJSONSchema: () => json,
      }))
        Object.defineProperty(field._zod, k, { value, configurable: true });
      return [key, field];
    }),
  );
  const all = z.object(shape);
  return m.refined
    ? all.superRefine((v, ctx) => void read(box.sync("__whole", kind, name, pack({ v })) as Read, ctx))
    : all;
}
