import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

export type DayOrder = "dmy" | "mdy";

// B270: a date such as 03/04/2026 that nothing in the file settles, asked as the two days it can be.
export function DayOrderAsk({
  sample,
  value,
  onChange,
}: {
  sample: string;
  value: DayOrder | undefined;
  onChange: (o: DayOrder) => void;
}) {
  const [a = 1, b = 1, y = 2000] = sample.split(/[^\d]+/).map(Number);
  const says = (day: number, month: number) =>
    new Date(Date.UTC(y < 100 ? 2000 + y : y, month - 1, day)).toLocaleDateString("en-GB", {
      day: "numeric",
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    });
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-3 rounded-lg bg-caution-soft px-4 py-3.5">
      <p id="day-order" className="min-w-0 flex-1 basis-56">
        <span className="font-semibold">Which day is {sample}?</span>{" "}
        <span className="text-muted-foreground">Your file could mean either.</span>
      </p>
      <ToggleGroup
        type="single"
        variant="outline"
        spacing={2}
        value={value ?? ""}
        onValueChange={(v) => v && onChange(v as DayOrder)}
        aria-labelledby="day-order"
        className="flex flex-wrap"
      >
        <ToggleGroupItem
          value="dmy"
          className="bg-card px-4 data-[state=on]:border-primary data-[state=on]:bg-primary data-[state=on]:text-primary-foreground"
        >
          {says(a, b)}
        </ToggleGroupItem>
        <ToggleGroupItem
          value="mdy"
          className="bg-card px-4 data-[state=on]:border-primary data-[state=on]:bg-primary data-[state=on]:text-primary-foreground"
        >
          {says(b, a)}
        </ToggleGroupItem>
      </ToggleGroup>
    </div>
  );
}
