import type { ReactNode } from "react";

// One tab's note and its add button, above its list.
export function TabBar({ note, action }: { note: string; action?: ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
      <p className="max-w-[62ch] text-sm text-muted-foreground">{note}</p>
      {action}
    </div>
  );
}
