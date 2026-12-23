import { Code } from "lucide-react";

// B357: a tool's code, for anyone who wants to see what it does with their data. added: it came from a
// file, so the link is only what its maker says.
export function CodeLink({ url, added = false }: { url: string | null | undefined; added?: boolean }) {
  if (!url) return null;
  return (
    <p className="flex items-start gap-3 text-sm text-muted-foreground">
      <Code aria-hidden className="mt-0.5 size-4 shrink-0" />
      <span>
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className="font-medium text-foreground underline underline-offset-4"
        >
          Read its code
        </a>
        {added
          ? ", where its maker says it is. What runs here is the file that was added."
          : ". It comes with Olanva and is open source."}
      </span>
    </p>
  );
}
