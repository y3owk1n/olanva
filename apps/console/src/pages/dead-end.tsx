import type { ReactNode } from "react";
import { Link, useLocation, useNavigate, useRouteError } from "react-router";
import { Wordmark } from "@/app/brand";
import { CopyButton } from "@/components/copy-button";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

// The route mark with one line cut. An event runs along it and drops off the end.
function CutLine({ fault = false }: { fault?: boolean }) {
  return (
    <svg
      viewBox="0 0 420 150"
      fill="none"
      strokeWidth={3}
      strokeLinecap="round"
      aria-hidden
      className="w-full max-w-md overflow-visible"
    >
      <g className="stroke-foreground/20">
        <path d="M60 75H372M60 75c70 0 70 48 130 48h182" />
        <circle cx={384} cy={75} r={10} />
        <circle cx={384} cy={123} r={10} />
      </g>
      <path d="M0 75h60c70 0 70-48 130-48h70" className={fault ? "stroke-fault" : "stroke-draft"} />
      <circle cx={384} cy={27} r={10} strokeDasharray="5 7" className="stroke-foreground/40" />
      <circle r={7} className={cn("dead-end-dot", fault ? "fill-fault" : "fill-draft")} />
    </svg>
  );
}

function DeadEnd({
  title,
  fault,
  alone,
  children,
  actions,
}: {
  title: string;
  fault?: boolean;
  alone: boolean;
  children: ReactNode;
  actions: ReactNode;
}) {
  const body = (
    <div role={fault ? "alert" : undefined} className="grid max-w-xl gap-8">
      <CutLine {...(fault && { fault })} />
      <div>
        <h1 className="text-4xl leading-tight font-semibold tracking-[-0.025em]">{title}</h1>
        <div className="mt-3 text-lg text-muted-foreground">{children}</div>
        <div className="mt-7 flex flex-wrap items-center gap-2">{actions}</div>
      </div>
    </div>
  );
  if (!alone) return <div className="py-8 md:py-16">{body}</div>;
  return (
    <div className="mx-auto flex min-h-svh max-w-5xl flex-col px-6 py-6">
      <Link to="/" aria-label="Olanva home" className="w-fit">
        <Wordmark className="text-xl" />
      </Link>
      <main className="grid flex-1 content-center py-12">{body}</main>
    </div>
  );
}

// alone: outside a workspace, so with no sidebar around it.
export function NotFound({ alone = false }: { alone?: boolean }) {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  // The workspace's id says nothing to a reader.
  const shown = alone ? pathname : `/${pathname.split("/").slice(3).join("/")}`;
  return (
    <DeadEnd
      title="This line goes nowhere"
      alone={alone}
      actions={
        <>
          <Button asChild>
            <Link to={alone ? "/" : pathname.split("/").slice(0, 3).join("/")}>
              {alone ? "Go to your workspaces" : "Go to Home"}
            </Link>
          </Button>
          <Button variant="ghost" onClick={() => navigate(-1)}>
            Go back
          </Button>
        </>
      }
    >
      There&apos;s no page at <span className="font-mono text-base break-all text-foreground">{shown}</span>. It may
      have moved, or the link lost a piece on the way.
    </DeadEnd>
  );
}

// A page that threw while drawing. Only the console is affected.
export function Crashed({ alone = false }: { alone?: boolean }) {
  const error = useRouteError();
  const { pathname } = useLocation();
  const text = error instanceof Error ? `${error.message}\n${error.stack ?? ""}` : String(error);
  return (
    <DeadEnd
      title="This page broke"
      fault
      alone={alone}
      actions={
        <>
          <Button onClick={() => location.reload()}>Reload the page</Button>
          <CopyButton
            value={`${pathname}\n${text}`}
            label="Copy the error for whoever runs Olanva"
            text="Copy the error"
          />
        </>
      }
    >
      That&apos;s on us, not you. It&apos;s only this screen: your events keep flowing. If a reload doesn&apos;t fix it,
      send the error to whoever runs Olanva.
    </DeadEnd>
  );
}
