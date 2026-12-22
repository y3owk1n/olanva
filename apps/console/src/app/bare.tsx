import type { ReactNode } from "react";
import { Link, NavLink } from "react-router";
import { Account } from "@/app/account";
import { Wordmark } from "@/app/brand";

const PLACES = [
  { to: "/", label: "Workspaces" },
  { to: "/tools", label: "Tools" },
];

// Pages outside a workspace: every workspace, and every tool.
export function Bare({ email, title, lede, action, children }: { email: string; title: ReactNode; lede?: ReactNode; action?: ReactNode; children: ReactNode }) {
  return (
    <div className="min-h-svh">
      <header className="border-b bg-sidebar">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-x-8 px-6">
          <Link to="/" aria-label="Fluxwren home" className="py-4">
            <Wordmark className="text-xl" />
          </Link>
          <nav aria-label="Main" className="flex gap-1 self-stretch max-sm:order-last max-sm:-mx-3 max-sm:basis-full">
            {PLACES.map((p) => (
              <NavLink
                key={p.to}
                to={p.to}
                end
                className="relative flex items-center rounded-sm px-3 text-sm text-muted-foreground outline-none after:absolute after:inset-x-3 after:-bottom-px after:h-0.5 after:origin-left after:scale-x-0 after:bg-foreground after:transition-transform after:duration-200 after:ease-out hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-[current=page]:font-medium aria-[current=page]:text-foreground aria-[current=page]:after:scale-x-100 max-sm:py-2.5"
              >
                {p.label}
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
            <h1 className="text-[1.95rem] leading-tight font-semibold tracking-[-0.02em]">{title}</h1>
            {lede && <p className="mt-1.5 max-w-[62ch] text-muted-foreground">{lede}</p>}
          </div>
          {action}
        </div>
        {children}
      </main>
    </div>
  );
}
