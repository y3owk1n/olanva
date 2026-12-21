import type { ReactNode } from "react";
import { Link } from "react-router";
import { Account } from "@/app/account";
import { Wordmark } from "@/app/brand";
import { cn } from "@/lib/utils";

// Pages outside a workspace: the workspace list and plugins.
export function Bare({ email, instanceAdmin, title, lede, className, children }: { email: string; instanceAdmin: boolean; title: string; lede?: string | undefined; className?: string; children: ReactNode }) {
  return (
    <div className="min-h-svh">
      <header className="mx-auto flex max-w-2xl items-center justify-between gap-4 px-6 pt-8">
        <Link to="/" aria-label="Workspaces">
          <Wordmark className="text-xl" />
        </Link>
        <Account email={email} instanceAdmin={instanceAdmin} compact />
      </header>
      <main className={cn("mx-auto max-w-2xl px-6 pt-14 pb-16", className)}>
        <h1 className="text-[1.95rem] font-semibold tracking-[-0.02em]">{title}</h1>
        {lede && <p className="mt-1.5 max-w-[62ch] text-muted-foreground">{lede}</p>}
        <div className="mt-8">{children}</div>
      </main>
    </div>
  );
}
