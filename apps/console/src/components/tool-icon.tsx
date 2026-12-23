import { Webhook } from "lucide-react";
import { Logo } from "@/components/logo";
import type { Module } from "@/lib/api";

// A tool as people know it, by its logo. A webhook has none.
export function KindIcon({ module, className }: { module: Module | undefined; className?: string }) {
  return (
    <Logo
      name={module?.name}
      title={module?.title}
      icon={!module || module.name === "webhook" ? Webhook : undefined}
      className={className ?? ""}
    />
  );
}

// What someone gets from sending events to a tool.
export const does = (m: Module) =>
  m.category === "ads"
    ? m.audience
      ? "Audiences for its ads to reach or leave out"
      : "Conversions, so its ads find more buyers"
    : m.category === "analytics"
      ? "Reports and funnels from your events"
      : m.category === "warehouse"
        ? "Every event, for your own queries"
        : m.category === "messaging"
          ? m.audience
            ? "Audiences and events for your campaigns"
            : "Messages when chosen events happen"
          : "Chosen events, to any web address";
