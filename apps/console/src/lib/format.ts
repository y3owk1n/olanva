const rtf = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
const dtf = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" });

export function ago(at: string | Date | null | undefined): string {
  if (!at) return "never";
  const s = Math.round((new Date(at).getTime() - Date.now()) / 1000);
  const abs = Math.abs(s);
  if (abs < 60) return rtf.format(s, "second");
  if (abs < 3600) return rtf.format(Math.round(s / 60), "minute");
  if (abs < 86_400) return rtf.format(Math.round(s / 3600), "hour");
  return rtf.format(Math.round(s / 86_400), "day");
}

export const when = (at: string | Date) => dtf.format(new Date(at));
export const count = (n: number) => n.toLocaleString("en");
// Delivered and failed across a destination's paths (statuses from DELIVERY_STATUSES).
export function deliveries(paths: Record<string, { statuses: Record<string, number> }> = {}) {
  const sum = (keys: string[]) => Object.values(paths).reduce((n, p) => n + keys.reduce((m, k) => m + (p.statuses[k] ?? 0), 0), 0);
  return { sent: sum(["sent", "fired"]), failed: sum(["dead", "failed"]) };
}
export const plural = (n: number, one: string, many = `${one}s`) => `${count(n)} ${n === 1 ? one : many}`;

// "destinations.meta" reads as "Destination meta".
export function itemLabel(item: string): string {
  const [section, ...rest] = item.split(".");
  const name = rest.join(".");
  if (section === "destinations") return `Destination ${name}`;
  if (section === "plan") return name === "*" ? "Events not in the plan" : `Event ${name}`;
  if (section === "rules") return `Codeless rule ${name}`;
  if (section === "audiences") return `Audience ${name}`;
  if (section === "rollups") return `Audience properties of ${name}`;
  if (section === "traitQueries") return `Trait query ${name}`;
  return section === "consent" ? "Consent map" : "Identity rules";
}
