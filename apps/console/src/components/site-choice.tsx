import { hostOf } from "@olanva/insights/channels";
import { Field, FieldLabel } from "@/components/ui/field";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useSources } from "@/pages/sources";

// B329: the business's sites, by name and without www.
export function useSites(): string[] {
  const list = (useSources().data ?? []).filter((s) => s.type === "browser").flatMap((s) => s.origins);
  return [...new Set(list.flatMap((o) => hostOf(o) ?? []))];
}

const ANY = "any";
// Which of them something counts on. A business with one is never asked.
export function SiteChoice({ value, onChange }: { value: string; onChange: (site: string) => void }) {
  const sites = useSites();
  if (sites.length < 2) return null;
  return (
    <Field>
      <FieldLabel htmlFor="on-site">On which site?</FieldLabel>
      <Select value={value || ANY} onValueChange={(v) => onChange(v === ANY ? "" : v)}>
        <SelectTrigger id="on-site" className="w-full sm:w-72">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ANY}>All of them</SelectItem>
          {sites.map((s) => (
            <SelectItem key={s} value={s}>
              {s}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  );
}
