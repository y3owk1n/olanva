import type { ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";

// A label that shows more below it when pressed.
export function Reveal({ label, children, className }: { label: ReactNode; children: ReactNode; className?: string }) {
  return (
    <Collapsible className={className}>
      <CollapsibleTrigger className="group/reveal inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ChevronRight className="size-3.5 transition-transform group-data-[state=open]/reveal:rotate-90" />
        {label}
      </CollapsibleTrigger>
      <CollapsibleContent>{children}</CollapsibleContent>
    </Collapsible>
  );
}

// Pretty JSON, for payloads and raw events.
export function Json({ value, title, className }: { value: unknown; title?: string; className?: string }) {
  return (
    <div className={cn("mt-2 min-w-0 rounded-lg bg-muted/60 px-3 py-2", className)}>
      {title && <p className="mb-1 text-xs font-medium">{title}</p>}
      <pre className="overflow-x-auto font-mono text-xs leading-relaxed">
        {value == null ? "nothing" : JSON.stringify(value, null, 2)}
      </pre>
    </div>
  );
}
