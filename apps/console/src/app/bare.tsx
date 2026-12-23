import type { ReactNode } from "react";
import { Link, NavLink } from "react-router";
import { Account } from "@/app/account";
import { Wordmark } from "@/app/brand";
import { Badge } from "@/components/ui/badge";
import { usePlugins } from "@/lib/plugin-file";
import { useMe, useWorkspaces } from "@/lib/workspace";

// several: only of use to someone with more than one workspace.
const PLACES: { to: string; label: string; admin?: true; several?: true }[] = [
  { to: "/", label: "Workspaces" },
  { to: "/results", label: "Results", several: true },
  { to: "/tools", label: "Tools" },
  { to: "/accounts", label: "Accounts", admin: true },
];

// Pages outside a workspace: every workspace, and every tool.
export function Bare({
  email,
  title,
  lede,
  action,
  children,
}: {
  email: string;
  title: ReactNode;
  lede?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  const admin = useMe().data?.instanceAdmin ?? false;
  const several = (useWorkspaces().data?.length ?? 0) > 1;
  // B289: newer versions waiting for an admin.
  const updates = usePlugins(admin).data?.plugins.filter((p) => p.newer).length ?? 0;
  return (
    <div className="min-h-svh">
      <header>
        <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-x-8 px-6">
          <Link to="/" aria-label="Olanva home" className="py-4">
            <Wordmark className="text-xl" />
          </Link>
          <nav aria-label="Main" className="flex gap-1 self-stretch max-sm:order-last max-sm:-mx-3 max-sm:basis-full">
            {PLACES.filter((p) => (admin || !p.admin) && (several || !p.several)).map((p) => (
              <NavLink
                key={p.to}
                to={p.to}
                end
                className="relative flex items-center rounded-sm px-3 text-sm text-muted-foreground outline-none after:absolute after:inset-x-3 after:-bottom-px after:h-0.5 after:origin-left after:scale-x-0 after:bg-foreground after:transition-transform after:duration-200 after:ease-out hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-[current=page]:font-medium aria-[current=page]:text-foreground aria-[current=page]:after:scale-x-100 max-sm:py-2.5"
              >
                {p.label}
                {p.to === "/tools" && updates > 0 && (
                  <Badge className="ml-1.5 px-1.5" aria-label={`${updates} ${updates === 1 ? "update" : "updates"}`}>
                    {updates}
                  </Badge>
                )}
              </NavLink>
            ))}
          </nav>
          <div className="ml-auto">
            <Account email={email} compact />
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-5xl px-6 pt-12 pb-20">
        <div className="mb-8 flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
          <div className="min-w-0">
            <h1 className="text-[2.1rem] leading-tight font-semibold tracking-[-0.012em]">{title}</h1>
            {lede && <p className="mt-1.5 max-w-[62ch] text-muted-foreground">{lede}</p>}
          </div>
          {action}
        </div>
        {children}
      </main>
    </div>
  );
}
