// One line in, three out: an event and the tools it is routed to.
export function RouteMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 40 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden className={className}>
      <path d="M2 12h12c6 0 8-9 14-9h10M14 12h24M14 12c6 0 8 9 14 9h10" />
    </svg>
  );
}

export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={`inline-flex items-center gap-2 font-extrabold tracking-[-0.03em] ${className ?? ""}`}>
      <RouteMark className="h-[0.8em] w-auto text-draft" />
      fluxwren
    </span>
  );
}
