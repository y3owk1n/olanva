import { cn } from "@/lib/utils";

// The O and the V of the name: a round O that opens in a V, as a coat does at the collar, with a
// pearl where the face would be. One customer, seen clearly. settle drops the pearl in, once.
export function Mark({
  className,
  pearl = "text-blush",
  settle = false,
}: {
  className?: string;
  pearl?: string;
  settle?: boolean;
}) {
  return (
    <svg viewBox="0 0 64 64" fill="currentColor" aria-hidden className={className}>
      <path
        d="M15 17.3A25 25 0 1 0 49 17.3L33.3 41.5a1.55 1.55 0 0 1-2.6 0Z"
        stroke="currentColor"
        strokeWidth="4"
        strokeLinejoin="round"
      />
      <circle cx="32" cy="14" r="10" className={cn(pearl, settle && "animate-settle")} />
    </svg>
  );
}

export function Wordmark({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-[0.34em] font-display leading-none font-[640] tracking-[-0.015em]",
        className,
      )}
    >
      <Mark className="h-[1.3em] w-auto text-mark" pearl="text-pearl" />
      Olanva
    </span>
  );
}
