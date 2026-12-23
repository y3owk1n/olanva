import { ArrowRight, ExternalLink } from "lucide-react";
import { Link } from "react-router";
import { NAV, pagesOf } from "@/app/nav";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import type { Workspace } from "@/lib/api";
import { NEWS, NOTES, VERSION } from "@/lib/whats-new";

const day = (on: string) =>
  new Date(`${on}T12:00:00`).toLocaleDateString("en", { day: "numeric", month: "long", year: "numeric" });

// B383. fresh is how many from the top they haven't read. Outside a workspace nothing links to a page.
export function WhatsNew({
  open,
  fresh,
  ws,
  onOpenChange,
  onGo,
}: {
  open: boolean;
  fresh: number;
  ws?: Workspace | undefined;
  onOpenChange: (open: boolean) => void;
  onGo?: (() => void) | undefined;
}) {
  const pages = ws
    ? pagesOf(
        ws,
        NAV.flatMap((g) => g.items),
      )
    : [];
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full gap-0 sm:max-w-md">
        <SheetHeader className="px-6 pt-6 pb-4">
          <SheetTitle className="text-2xl">What's new</SheetTitle>
          <SheetDescription>What changed in Olanva, the latest first.</SheetDescription>
        </SheetHeader>
        <ul aria-label="What's new" className="min-h-0 flex-1 divide-y overflow-y-auto px-6">
          {NEWS.map((n, i) => {
            const page = pages.find((p) => p.to === n.to);
            return (
              <li key={n.on + n.title} className="grid gap-1.5 py-5">
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                  <time dateTime={n.on}>{day(n.on)}</time>
                  {i < fresh && <Badge variant="secondary">New</Badge>}
                </div>
                <h3 className="font-medium">{n.title}</h3>
                <p className="text-sm text-muted-foreground">{n.says}</p>
                {ws && page && (
                  <Button variant="link" size="sm" asChild className="h-auto justify-self-start p-0 has-[>svg]:px-0">
                    <Link to={`/w/${ws.id}/${page.to}`} onClick={() => (onOpenChange(false), onGo?.())}>
                      Open {page.label} <ArrowRight />
                    </Link>
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
        <SheetFooter className="flex-row items-center justify-between border-t px-6 py-4 text-sm text-muted-foreground">
          <span>Version {VERSION}</span>
          <Button variant="link" size="sm" asChild className="h-auto p-0 has-[>svg]:px-0">
            <a href={NOTES} target="_blank" rel="noreferrer">
              Release notes <ExternalLink />
            </a>
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
