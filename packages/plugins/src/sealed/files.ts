import { readFileSync } from "node:fs";
import { createRequire, findPackageJSON } from "node:module";
import { dirname, join, posix, sep } from "node:path";
import { pathToFileURL } from "node:url";

// Where a sealed plugin's imports come from (D42): its own file, or the kit and zod of this Olanva.
// Nothing else on this machine can be named.

const OWN = "plugin:/";
const HOST = "olanva:";
const GIVEN = ["@olanva/plugin-kit", "zod"];

// The parts of Node the kit and a tool's signatures use, made of what is in the box.
const NODE: Record<string, string> = {
  "node:crypto":
    "const c = globalThis.__crypto; export const { createHash, createHmac, randomUUID, randomBytes, timingSafeEqual } = c; const no = () => { throw new Error('a sealed plugin has no private keys') }; export const createSign = no, createPrivateKey = no, createPublicKey = no; export default c;",
  "node:util": "export const isDeepStrictEqual = (a, b) => JSON.stringify(a) === JSON.stringify(b);",
  // The kit reads version ranges with it, which only the host does.
  semver:
    "const no = () => { throw new Error('not in a sealed plugin') }; export default { validRange: no, satisfies: no };",
};

const kit = createRequire(import.meta.url).resolve("@olanva/plugin-kit");

const pick = (v: unknown): string | undefined => {
  if (typeof v === "string") return v;
  if (!v || typeof v !== "object") return undefined;
  const o = v as Record<string, unknown>;
  return pick(o["import"]) ?? pick(o["module"]) ?? pick(o["default"]);
};
// The file a package gives an import, as Node would find it from another file.
function installed(spec: string, from: string): string {
  const parts = spec.split("/");
  const name = parts.splice(0, spec.startsWith("@") ? 2 : 1).join("/");
  const at = spec.startsWith("@olanva/plugin-kit")
    ? findPackageJSON(pathToFileURL(kit))
    : findPackageJSON(name, pathToFileURL(from));
  if (!at) throw new Error(`${name} is not here`);
  const pj = JSON.parse(readFileSync(at, "utf8")) as {
    exports?: Record<string, unknown>;
    module?: string;
    main?: string;
  };
  const sub = parts.length ? `./${parts.join("/")}` : ".";
  const file = pj.exports ? pick(pj.exports[sub]) : sub === "." ? (pj.module ?? pj.main) : sub;
  if (!file) throw new Error(`${spec} is not part of ${name}`);
  return join(dirname(at), file);
}

// The name each import goes by, and the text behind a name.
export function modulesOf(files: ReadonlyMap<string, Buffer>) {
  return {
    entry: (path: string) => OWN + posix.normalize(path),
    normalize(from: string, spec: string): string {
      const node = spec === "crypto" || spec === "util" ? `node:${spec}` : spec;
      if (node.startsWith("node:")) {
        if (!(node in NODE)) throw new Error(`a sealed plugin can't use ${spec}`);
        return node;
      }
      if (from.startsWith(HOST)) {
        const here = from.slice(HOST.length);
        if (spec in NODE) return spec;
        return HOST + (spec.startsWith(".") ? join(dirname(here), spec) : installed(spec, here));
      }
      if (spec.startsWith(".")) return OWN + posix.normalize(posix.join(posix.dirname(from.slice(OWN.length)), spec));
      if (spec.startsWith(OWN)) return spec;
      if (GIVEN.some((g) => spec === g || spec.startsWith(`${g}/`))) return HOST + installed(spec, kit);
      throw new Error(`it imports ${spec}, which isn't inside its file`);
    },
    load(name: string): string {
      const node = NODE[name];
      if (node) return node;
      // Only ever a name made above, from the kit's or zod's own imports.
      if (name.startsWith(HOST)) return readFileSync(name.slice(HOST.length).split("/").join(sep), "utf8");
      const file = files.get(name.slice(OWN.length));
      if (!file) throw new Error(`it imports ${name.slice(OWN.length)}, which isn't inside its file`);
      const text = file.toString("utf8");
      return name.endsWith(".json") ? `export default ${text}` : text;
    },
  };
}
