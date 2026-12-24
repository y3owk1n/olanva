import { useParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { Link2Off } from "lucide-react";
import { Wordmark } from "@/app/brand";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { ApiFailure, get, type Workspace } from "@/lib/api";
import { Failed, WorkspaceProvider } from "@/lib/workspace";
import { PerformancePage } from "@/pages/performance";
import { lost } from "@/lib/missing";

// B323: what a client's link opens. The same page as inside, with nowhere else to go.
export function Shared() {
  const { token } = useParams();
  const path = `/share/${token}`;
  const q = useQuery({
    queryKey: ["share", token],
    queryFn: () => get<Pick<Workspace, "name" | "kind" | "buyers" | "currency">>(`${path}/`),
    retry: (n, err) => !(err instanceof ApiFailure && err.status === 404) && n < 2,
  });
  const failed = lost(q);
  if (failed && !(failed instanceof ApiFailure && failed.status < 500 && failed.status > 0))
    return (
      <main className="mx-auto grid min-h-svh max-w-xl content-center px-6">
        <Failed error={failed} retry={() => q.refetch()} />
      </main>
    );
  if (failed)
    return (
      <main className="mx-auto grid min-h-svh max-w-xl content-center px-6">
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Link2Off />
            </EmptyMedia>
            <EmptyTitle>Nothing to see here now</EmptyTitle>
            <EmptyDescription>{failed.message}.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      </main>
    );
  if (!q.data) return null;
  const ws: Workspace = {
    id: "",
    approvals: "off",
    role: "reports",
    approver: false,
    group: null,
    groupId: null,
    rules: { approvals: "off", consent: false },
    shared: true,
    ...q.data,
  };
  return (
    <WorkspaceProvider
      value={{ me: { email: "", instanceAdmin: false, mail: false, twoStep: false, owesTwoStep: false }, ws, path }}
    >
      <div className="mx-auto max-w-6xl px-4 pt-6 pb-16 sm:px-6 md:px-10 md:pt-10">
        <p className="mb-6 text-lg font-semibold">{q.data.name}</p>
        <main>
          <PerformancePage />
        </main>
        <footer className="mt-14 flex items-center gap-2 text-sm text-muted-foreground">
          Counted by <Wordmark className="text-base text-foreground" />
        </footer>
      </div>
    </WorkspaceProvider>
  );
}
