import { Check, Circle } from "lucide-react";
import { useEffect, useRef } from "react";
import { cn } from "@/lib/utils";

export type Step = { id: string; done: boolean; title: string; body: React.ReactNode };

// A step that ticks while the page is open pops its mark.
export function Steps({ steps }: { steps: Step[] }) {
  const was = useRef<Set<string>>(undefined);
  const fresh = new Set(was.current ? steps.filter((s) => s.done && !was.current!.has(s.id)).map((s) => s.id) : []);
  useEffect(() => {
    was.current = new Set(steps.filter((s) => s.done).map((s) => s.id));
  });
  return (
    <ol aria-label="Setup steps" className="grid grid-cols-[minmax(0,1fr)]">
      {steps.map((s, n) => (
        <li key={s.id} className="relative flex gap-4 pb-6 last:pb-0">
          {n < steps.length - 1 && (
            <span
              aria-hidden
              className={cn(
                "absolute top-7 bottom-1 left-[11px] w-0.5 transition-colors duration-500",
                s.done ? "bg-flow" : "bg-border",
              )}
            />
          )}
          {s.done ? (
            <Check
              className={cn(
                "relative size-6 shrink-0 rounded-full bg-flow p-1 text-flow-foreground",
                fresh.has(s.id) && "animate-pop",
              )}
              role="img"
              aria-label="Done"
            />
          ) : (
            <Circle className="relative size-6 shrink-0 text-input" strokeWidth={2.5} role="img" aria-label="Not yet" />
          )}
          <div className="min-w-0 flex-1">
            <p className="font-medium">{s.title}</p>
            <div className="mt-1 text-sm text-muted-foreground">{s.body}</div>
          </div>
        </li>
      ))}
    </ol>
  );
}
