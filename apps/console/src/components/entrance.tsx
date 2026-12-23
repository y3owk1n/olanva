import type { ReactNode } from "react";
import { Mark, Wordmark } from "@/app/brand";

// The page someone comes in by: what they fill in, beside what Olanva is.
export function Entrance({ children }: { children: ReactNode }) {
  return (
    <main className="grid min-h-dvh lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
      <div className="grid place-items-center px-6 py-12">
        <div className="w-full max-w-sm">
          <Wordmark className="text-[2.6rem]" />
          <h1 className="mt-8 text-2xl font-semibold lg:sr-only">See how you&apos;re selling, and what brings it.</h1>
          {children}
        </div>
      </div>
      <div
        className="relative m-3 hidden overflow-hidden rounded-[2rem] bg-damson text-draft-foreground lg:block"
        aria-hidden
      >
        <Mark
          settle
          className="absolute -right-[16%] -bottom-[24%] w-[104%] text-[color-mix(in_oklab,var(--damson)_86%,white)]"
        />
        <p className="relative max-w-[15ch] p-12 font-display text-5xl leading-[1.08] font-semibold tracking-[-0.015em] xl:p-16 xl:text-6xl">
          See how you’re selling, and what brings it.
        </p>
      </div>
    </main>
  );
}
