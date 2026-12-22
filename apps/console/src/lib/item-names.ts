import { useDraft } from "@/lib/workspace";
import { useCatalogue } from "@/pages/destinations";

// What people called each thing a change names, by its path, for itemLabel.
export function useItemNames(): Record<string, string> {
  const config = useDraft().data?.config;
  const titles = new Map((useCatalogue().data ?? []).map((m) => [m.name, m.title]));
  const out: Record<string, string> = {};
  for (const [k, a] of Object.entries(config?.audiences ?? {})) out[`audiences.${k}`] = a.name;
  for (const [k, d] of Object.entries(config?.destinations ?? {})) {
    const title = titles.get(d.module);
    if (title) out[`destinations.${k}`] = title.toLowerCase() === k ? title : `${title} (${k})`;
  }
  return out;
}
