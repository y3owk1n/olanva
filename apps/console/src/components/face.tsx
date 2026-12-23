import { UserRound } from "lucide-react";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { cn } from "@/lib/utils";

export const ANON = "Anonymous visitor";
const initials = (name: string) =>
  name
    .replace(/@.*/, "")
    .split(/[\s._-]+/)
    .slice(0, 2)
    .map((x) => x[0]?.toUpperCase())
    .join("");

// A steady soft color per person, so a face is easy to spot again.
const hue = (name: string) => [...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);

export function Face({ name, className }: { name: string; className?: string }) {
  const h = hue(name);
  return (
    <Avatar className={cn("size-10", className)}>
      <AvatarFallback
        className={name === ANON ? "bg-muted text-muted-foreground" : "font-semibold"}
        style={
          name === ANON
            ? undefined
            : {
                backgroundColor: `light-dark(oklch(0.92 0.045 ${h}), oklch(0.4 0.06 ${h}))`,
                color: `light-dark(oklch(0.38 0.09 ${h}), oklch(0.93 0.04 ${h}))`,
              }
        }
      >
        {name === ANON ? <UserRound className="size-[45%]" /> : initials(name)}
      </AvatarFallback>
    </Avatar>
  );
}
