import { isDeepStrictEqual } from "node:util";
import type { DestinationModule, RoutedEvent } from "./destination.js";
import { manifestSchema, type Manifest } from "./manifest.js";
import { prepare } from "./prepare.js";
import type { SourceModule } from "./source.js";

// Input events and the exact payloads expected, per module (B39).
export type Fixture = {
  name: string;
  settings: unknown;
  event: Record<string, unknown>;
  expected: unknown;
  country?: string;
};

// What a plugin's entry exports as olanva. A built-in exports the same (D37).
export type Plugin = {
  destinations?: DestinationModule<any>[];
  sources?: SourceModule<any>[];
  fixtures?: Record<string, Fixture[]>;
};

export type Checked = { manifest: Manifest; problems: string[] };

// B238: what every plugin must be, built-in or not. The manifest parses, every module it
// exports is declared and every declared one exported, so the hosts and purposes shown cover
// all of it, and its settings are zod 4, which the console and publish read.
export function check(olanvaField: unknown, plugin: Plugin): Checked {
  const parsed = manifestSchema.safeParse(olanvaField);
  if (!parsed.success) {
    const i = parsed.error.issues[0]!;
    return {
      manifest: { modules: [] },
      problems: [
        `its package.json needs an olanva field naming its modules (olanva.${i.path.join(".")}: ${i.message})`,
      ],
    };
  }
  const manifest = parsed.data;
  const problems: string[] = [];
  const declared = new Map(manifest.modules.map((m) => [`${m.kind}:${m.name}`, m]));
  const dest = new Map((plugin.destinations ?? []).map((m) => [m.name, m]));
  const src = new Map((plugin.sources ?? []).map((m) => [m.name, m]));
  for (const name of dest.keys())
    if (!declared.has(`destination:${name}`))
      problems.push(`it exports the destination ${name}, which its manifest does not declare`);
  for (const name of src.keys())
    if (!declared.has(`source:${name}`))
      problems.push(`it exports the source ${name}, which its manifest does not declare`);
  for (const spec of manifest.modules) {
    const m = spec.kind === "source" ? src.get(spec.name) : dest.get(spec.name);
    if (!m) {
      problems.push(`it declares the ${spec.kind} ${spec.name} but does not export it`);
      continue;
    }
    if (m.title !== spec.title) problems.push(`${spec.name} is titled ${m.title}, and its manifest says ${spec.title}`);
    if (!(m.settings as { _zod?: unknown } | undefined)?._zod)
      problems.push(`${spec.name} has settings that are not a zod 4 schema`);
    // A module that names its purposes names the ones its manifest shows the admin.
    const own = (m as DestinationModule<any>).purposes;
    if (own && own.join() !== spec.purposes.join())
      problems.push(
        `${spec.name} needs ${own.join(", ") || "no purposes"}, and its manifest says ${spec.purposes.join(", ") || "none"}`,
      );
    // D42: it would get none, so its audience or its matching would never work.
    const d = m as DestinationModule<any>;
    if (spec.kind === "destination" && !spec.personal && (d.audience || d.hashed?.some((h) => h.kind !== "id")))
      problems.push(`${spec.name} uses personal details, and its manifest does not ask for them (personal)`);
    if (spec.kind === "destination" && (m as DestinationModule<any>).browser && !spec.browser)
      problems.push(`${spec.name} has a browser part its manifest does not declare`);
    if (spec.kind === "source") {
      // D60: what runs on a page has a script, and nothing secret, as anyone can read it there.
      const s = m as SourceModule<any>;
      if (s.kind === "page" && !spec.browser)
        problems.push(`${spec.name} runs on the page, and its manifest names no script for it (browser)`);
      if (s.kind === "page" && s.secrets.length)
        problems.push(`${spec.name} runs on the page, so it can't have secrets`);
      if (s.kind !== "page" && s.kind !== "webhook" && spec.browser)
        problems.push(`${spec.name} has a script, and only a page source or a webhook runs one`);
    }
  }
  // The page finds each script by its module's name.
  const scripts = manifest.modules.filter((m) => m.browser).map((m) => m.name);
  for (const name of new Set(scripts.filter((n, i) => scripts.indexOf(n) !== i)))
    problems.push(`it has two modules named ${name} with a script each`);
  return { manifest, problems };
}

// B39: each destination that maps events turns its fixtures into the exact payloads expected,
// through the same platform step delivery runs (D14). A warehouse or audience maps nothing.
export async function checkFixtures(plugin: Plugin): Promise<string[]> {
  const problems: string[] = [];
  for (const module of plugin.destinations ?? []) {
    if (module.warehouse || module.audience) continue;
    const cases = plugin.fixtures?.[module.name] ?? [];
    if (!cases.length) problems.push(`${module.name} has no fixtures`);
    for (const f of cases) {
      const settings = module.settings.parse(f.settings);
      const p = await prepare(module, f.event as RoutedEvent, settings, f.country ? { country: f.country } : {});
      const ok = f.expected === null ? "skip" in p : isDeepStrictEqual(p, { payload: f.expected, issues: [] });
      if (!ok)
        problems.push(`${module.name}, ${f.name}: expected ${JSON.stringify(f.expected)}, got ${JSON.stringify(p)}`);
    }
  }
  return problems;
}
