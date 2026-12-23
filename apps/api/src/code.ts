import { builtIns } from "@olanva/destinations";
import { sourcePlugins } from "@olanva/sources";

// B357: where each tool that comes with Olanva can be read. A package's folder has its name.
const REPO = "https://github.com/y3owk1n/olanva/tree/main/integrations";

const at = new Map<string, string>();
for (const [pkg, p] of Object.entries({ ...builtIns, ...sourcePlugins })) {
  const url = `${REPO}/${pkg.replace("@olanva/", "")}`;
  for (const m of p.destinations ?? []) at.set(`destination:${m.name}`, url);
  for (const m of p.sources ?? []) at.set(`source:${m.name}`, url);
}
export const codeOf = (kind: "destination" | "source", name: string): string | null =>
  at.get(`${kind}:${name}`) ?? null;
