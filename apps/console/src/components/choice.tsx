import type { ReactNode } from "react";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

// One of a few, for what the page shows. It looks as tabs do, which are for when each has a panel of its own.
export function Choice<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly (readonly [T, ReactNode])[];
  // None of them, when it is something else.
  value: T | undefined;
  onChange: (v: T) => void;
}) {
  return (
    <ToggleGroup
      type="single"
      spacing={0.5}
      aria-label={label}
      value={value ?? ""}
      // One always stays.
      onValueChange={(v) => v && onChange(v as T)}
      className="h-9 rounded-lg bg-muted p-[3px]"
    >
      {options.map(([k, says]) => (
        <ToggleGroupItem
          key={k}
          value={k}
          className="h-full rounded-md border border-transparent px-2 text-muted-foreground hover:bg-transparent hover:text-foreground data-[state=on]:bg-background data-[state=on]:text-foreground data-[state=on]:shadow-sm dark:data-[state=on]:border-input dark:data-[state=on]:bg-input/30"
        >
          {says}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}
