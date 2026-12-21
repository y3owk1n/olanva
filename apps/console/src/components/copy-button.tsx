import { useEffect, useState } from "react";
import { Check, Copy } from "lucide-react";
import { InputGroupButton } from "@/components/ui/input-group";
import { cn } from "@/lib/utils";

// Copies a value and turns its icon into a tick for a moment. The name stays the same.
export function CopyButton({ value, label }: { value: string; label: string }) {
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return;
    const t = setTimeout(() => setDone(false), 1600);
    return () => clearTimeout(t);
  }, [done]);
  const icon = "absolute transition-[opacity,transform] duration-200 ease-out";
  return (
    <InputGroupButton size="icon-xs" aria-label={label} onClick={() => void navigator.clipboard.writeText(value).then(() => setDone(true))} className="relative">
      <Copy className={cn(icon, done && "scale-50 opacity-0")} />
      <Check className={cn(icon, "text-flow", !done && "scale-50 opacity-0")} />
      <span aria-live="polite" className="sr-only">
        {done ? "Copied" : ""}
      </span>
    </InputGroupButton>
  );
}
