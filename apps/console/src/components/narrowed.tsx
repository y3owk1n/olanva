import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FACTS, factName, type Fact, type Only } from "@/lib/insights";

// B318: what the page is narrowed to, each one tap from gone.
export function Narrowed({ only, narrow }: { only: Only; narrow: (f: Fact, v: string | null) => void }) {
  const facts = Object.entries(only) as [Fact, string][];
  if (!facts.length) return null;
  return (
    <ul aria-label="Only showing" className="flex flex-wrap items-center gap-2">
      {facts.map(([f, v]) => (
        <li key={f} className="inline-flex h-8 max-w-full items-center gap-1 rounded-md bg-primary pl-3 pr-1 text-sm text-primary-foreground">
          <span className="opacity-75">{FACTS[f]}</span>
          <span className="truncate font-medium">{factName(f, v)}</span>
          <Button variant="ghost" size="icon" className="size-6 text-primary-foreground hover:bg-primary-foreground/15 hover:text-primary-foreground" aria-label={`Stop showing only ${factName(f, v)}`} onClick={() => narrow(f, null)}>
            <X />
          </Button>
        </li>
      ))}
    </ul>
  );
}
