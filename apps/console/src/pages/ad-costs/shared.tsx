import { PLATFORM } from "@/lib/insights";
import { cn } from "@/lib/utils";
import type { Preview } from "@/pages/ad-costs/from-file";

export type { AdCosts as Costs, CostPlatform as Platform, Amount } from "@olanva/api-types";

export const local = (at: number) =>
  new Date(at - new Date(at).getTimezoneOffset() * 60_000).toISOString().slice(0, 10);

export const day = (d: string) =>
  new Date(`${d}T12:00:00`).toLocaleDateString("en", {
    month: "short",
    day: "numeric",
    ...(d.slice(0, 4) !== local(Date.now()).slice(0, 4) && { year: "numeric" }),
  });

export const days = (from: string, to: string) => (from === to ? day(from) : `${day(from)} to ${day(to)}`);

export const named = (p: string) => (p === "other" ? "Everything else" : `${PLATFORM[p]} Ads`);

// A spreadsheet's text. Some ad tools and Excel write it as UTF-16.
export async function textOf(f: File) {
  const bytes = new Uint8Array(await f.arrayBuffer());
  const mark =
    bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : "utf-8";
  return new TextDecoder(mark).decode(bytes);
}

export const lastMonth = () => ({ from: local(Date.now() - 29 * 86_400_000), to: local(Date.now()) });

// The cost day by day, so a gap or a wrong month is seen before it goes in.
export function Bars({ series }: { series: Preview["series"] }) {
  const by = new Map(series.map((s) => [s.day, s.amount]));
  const start = Date.parse(series[0]!.day);
  const n = Math.round((Date.parse(series.at(-1)!.day) - start) / 86_400_000) + 1;
  const all = Array.from({ length: n }, (_, i) => new Date(start + i * 86_400_000).toISOString().slice(0, 10));
  const most = Math.max(...by.values(), 1e-9);
  return (
    <div>
      <div aria-hidden className={cn("flex h-20 items-end border-b", n <= 62 && "gap-0.5")}>
        {all.map((d) => (
          <span
            key={d}
            className="min-w-px flex-1 rounded-t-xs bg-flow transition-[height] duration-300 ease-out"
            style={{ height: `${((by.get(d) ?? 0) / most) * 100}%` }}
          />
        ))}
      </div>
      <p aria-hidden className="mt-1 flex justify-between text-xs text-muted-foreground">
        <span>{day(all[0]!)}</span>
        <span>{day(all.at(-1)!)}</span>
      </p>
    </div>
  );
}
