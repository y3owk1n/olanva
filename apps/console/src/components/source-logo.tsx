import { FileSpreadsheet, Globe, type LucideIcon, Server, Webhook } from "lucide-react";
import { Logo } from "@/components/logo";
import type { Source } from "@/lib/api";
import { HOOKS } from "@/lib/sources";

const ownIcon = (s: Pick<Source, "type" | "module">): LucideIcon | undefined =>
  s.type === "browser"
    ? Globe
    : s.type === "server"
      ? Server
      : HOOKS.includes(s.module ?? "")
        ? Webhook
        : s.module === "csv"
          ? FileSpreadsheet
          : undefined;

// Where events come from: an app by its logo, anything of their own by what it is.
export function SourceLogo({
  s,
  title,
  className,
}: {
  s: Pick<Source, "type" | "module">;
  title?: string | undefined;
  className?: string;
}) {
  return <Logo name={s.module ?? undefined} title={title} icon={ownIcon(s)} className={className ?? ""} />;
}
