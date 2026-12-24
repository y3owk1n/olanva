import { createContext, use, useEffect, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Unplug } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { sentence } from "./format";
import { saysIt } from "./missing";
import { ApiFailure, call, get, type Config, type Draft, type Me, type Workspace } from "./api";

type Ctx = { me: Me; ws: Workspace; path: string };
const WorkspaceContext = createContext<Ctx | null>(null);

export function WorkspaceProvider({ value, children }: { value: Ctx; children: ReactNode }) {
  return <WorkspaceContext value={value}>{children}</WorkspaceContext>;
}

export function useWorkspace(): Ctx {
  const c = use(WorkspaceContext);
  if (!c) throw new Error("useWorkspace outside a workspace");
  return c;
}

export const can = (ws: Workspace, action: "edit" | "manage") =>
  action === "edit" ? ws.role === "owner" || ws.role === "marketer" : ws.role === "owner";

export function useMe() {
  return useQuery({ queryKey: ["me"], queryFn: () => get<Me>("/me"), retry: false });
}

export function useWorkspaces() {
  return useQuery({
    queryKey: ["workspaces"],
    queryFn: () => get<{ workspaces: Workspace[] }>("/workspaces").then((r) => r.workspaces),
  });
}

// The workspace's one shared draft (B152). Every save names the revision it started from.
export function useDraft() {
  const { path, ws } = useWorkspace();
  const qc = useQueryClient();
  const key = ["draft", path];
  // A read that started before a save can land after it. It never replaces a newer revision.
  const query = useQuery({
    queryKey: key,
    enabled: ws.role !== "reports",
    queryFn: async () => {
      const d = await get<Draft>(`${path}/draft`);
      const cur = qc.getQueryData<Draft>(key);
      return cur && cur.revision > d.revision ? cur : d;
    },
  });
  // Saves run one at a time, each from the draft the last one returned.
  const save = useMutation({
    scope: { id: `draft:${path}` },
    onMutate: () => qc.cancelQueries({ queryKey: key }),
    mutationFn: async (edit: (c: Config) => Config) => {
      const d = qc.getQueryData<Draft>(key) ?? (await get<Draft>(`${path}/draft`));
      return call<Draft>("PUT", `${path}/draft`, { config: edit(structuredClone(d.config)), revision: d.revision });
    },
    onSuccess: (d) => qc.setQueryData(key, d),
    onError: (err) => {
      if (err instanceof ApiFailure && err.status === 409) void qc.invalidateQueries({ queryKey: key });
      showError(err);
    },
  });
  return { ...query, save };
}

// What a screen shows when its data could not be loaded.
export function Failed({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => saysIt(error), [error]);
  return (
    <Empty role="alert" className="border border-fault/30">
      <EmptyHeader>
        <EmptyMedia variant="icon" className="bg-fault/10 text-fault">
          <Unplug />
        </EmptyMedia>
        <EmptyTitle>{error instanceof ApiFailure ? "This page couldn't load" : "Can't reach Olanva"}</EmptyTitle>
        <EmptyDescription>
          {error instanceof ApiFailure ? `${sentence(error.message)}.` : "Check your connection, then try again."}
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button variant="outline" onClick={retry}>
          Try again
        </Button>
      </EmptyContent>
    </Empty>
  );
}

// The same for a part of one, in a line.
export function FailedPart({ error, children }: { error: unknown; children: ReactNode }) {
  useEffect(() => saysIt(error), [error]);
  return <span className="text-sm text-fault">{children}</span>;
}

export function showError(err: unknown) {
  if (err instanceof ApiFailure) {
    toast.error(
      err.message,
      err.issues.length ? { description: err.issues.map((i) => `${i.path}: ${i.message}`).join("\n") } : {},
    );
  } else toast.error((err as Error).message);
}
