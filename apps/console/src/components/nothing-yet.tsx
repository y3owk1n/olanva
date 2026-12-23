import { ChartLine } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { useSources } from "@/lib/sources";
import { can, useWorkspace } from "@/lib/workspace";

// Nothing to draw. Before anything has ever come in, an example shows what will be here (B277).
export function NothingYet({
  title,
  page,
  example,
  children,
}: {
  title: string;
  page: string;
  example: ReactNode;
  children: ReactNode;
}) {
  const { ws } = useWorkspace();
  const reports = ws.role === "reports";
  const sources = useSources().data;
  if (reports)
    return (
      <Empty className="border">
        <EmptyHeader>
          <EmptyTitle>{title}</EmptyTitle>
          <EmptyDescription>{children}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  if (!sources) return null;
  if (sources.some((s) => s.everSent))
    return (
      <Empty className="border">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <ChartLine />
          </EmptyMedia>
          <EmptyTitle>{title}</EmptyTitle>
          <EmptyDescription>{children}</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button asChild variant="outline">
            <Link to="../sources" relative="path">
              Open sources
            </Link>
          </Button>
        </EmptyContent>
      </Empty>
    );
  const site = sources.find((s) => s.type === "browser");
  const manage = can(ws, "manage");
  return (
    <>
      <section
        aria-label="Next step"
        className="mb-6 flex flex-wrap items-center gap-x-6 gap-y-4 rounded-xl border bg-card p-5 md:px-6"
      >
        <div className="min-w-0 flex-1 basis-72">
          <h2 className="text-xl font-semibold">This is what {page} will show you</h2>
          <p className="mt-1 text-muted-foreground">
            The numbers below are made up. Yours take their place once{" "}
            {site ? "the tag is on your site" : manage ? "you add your website" : "a workspace owner adds your website"}
            .
          </p>
        </div>
        {(site || manage) && (
          <Button asChild>
            <Link to={site ? `../sources/${site.id}` : "../sources?do=add"} relative="path">
              {site ? "Get the tag" : "Add your website"}
            </Link>
          </Button>
        )}
      </section>
      <p className="mb-2 text-sm font-medium text-muted-foreground">Example</p>
      <div
        inert
        aria-hidden
        className="max-h-[52rem] overflow-hidden mask-b-from-60% opacity-80 select-none print:hidden"
      >
        {example}
      </div>
    </>
  );
}
