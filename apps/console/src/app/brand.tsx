// A wren, with its tail held up as wrens do. Three streams run down the feathers into one bird.
// The eye is a hole, so the mark works on any background.
export function Wren({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 66 62" fill="currentColor" fillRule="evenodd" aria-hidden className={className}>
      <path d="M2 21a3 3 0 0 1 6 0C8.5 32 13.5 40 21 44.5C15 37 11.5 26 11.5 13a3 3 0 0 1 6 0C17.5 25 21.5 34 28.5 39C24.5 30 22.5 19 22.5 6.5a3 3 0 0 1 6 0C28.5 16 30 24 33.5 30.5C33.5 21 40 14.5 48 14.5C54 14.5 58 18.5 59 23.5L64 26.5L59 29.5C59 46 49.5 58 34.5 58C15.5 58 2 42 2 21ZM51.6 24.5a2.6 2.6 0 1 0-5.2 0a2.6 2.6 0 1 0 5.2 0Z" />
    </svg>
  );
}

export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={`inline-flex items-center gap-[0.32em] font-extrabold tracking-[-0.03em] ${className ?? ""}`}>
      <Wren className="h-[1.25em] w-auto text-draft" />
      fluxwren
    </span>
  );
}
