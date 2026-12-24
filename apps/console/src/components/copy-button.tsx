import { useEffect, useState } from "react";
import { Check, Copy } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { InputGroupButton } from "@/components/ui/input-group";
import { copy } from "@/lib/copy";
import { cn } from "@/lib/utils";

// Copies a value and turns its icon into a tick for a moment. The name stays the same.
// With text it is a small button of its own, otherwise an icon inside an input group.
export function CopyButton({ value, label, text }: { value: string; label: string; text?: string }) {
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return;
    const t = setTimeout(() => setDone(false), 1600);
    return () => clearTimeout(t);
  }, [done]);
  const icon = "absolute transition-[opacity,transform] duration-200 ease-out";
  const take = () =>
    void copy(value).then(
      () => setDone(true),
      () => toast.error("Your browser didn't allow copying. Select it and copy it yourself."),
    );
  const inner = (
    <>
      <span className="relative grid size-4 place-items-center">
        <Copy className={cn(icon, done && "scale-50 opacity-0")} />
        <Check className={cn(icon, "text-flow", !done && "scale-50 opacity-0")} />
      </span>
      <span aria-live="polite" className="sr-only">
        {done ? "Copied" : ""}
      </span>
    </>
  );
  if (text)
    return (
      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-label={label}
        onClick={take}
        className="-my-1 h-7 px-2 text-muted-foreground"
      >
        {inner}
        {done ? "Copied" : text}
      </Button>
    );
  return (
    <InputGroupButton size="icon-xs" aria-label={label} onClick={take}>
      {inner}
    </InputGroupButton>
  );
}
