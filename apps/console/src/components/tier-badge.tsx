import { BadgeCheck } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import type { Tier } from "@/lib/api";

// D37: what the plugin index says about a plugin, in a word. One it doesn't list is a plugin
// nobody has listed, which is worth saying too.
export const TIER: Record<Tier | "unlisted", { label: string; says: string }> = {
  "built-in": { label: "Built-in", says: "Comes with Fluxwren." },
  verified: { label: "Verified", says: "Reviewed by the Fluxwren team." },
  community: { label: "Community", says: "Listed by its author. Not reviewed." },
  unlisted: { label: "Plugin", says: "Not in the plugin index." },
};

export function TierBadge({ tier }: { tier: Tier | null }) {
  const t = TIER[tier ?? "unlisted"];
  return (
    <Badge variant={tier === "verified" ? "secondary" : "outline"} title={t.says} className="font-normal">
      {tier === "verified" && <BadgeCheck aria-hidden />}
      {t.label}
    </Badge>
  );
}
