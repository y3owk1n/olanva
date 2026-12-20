import { createContext, use, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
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

export const can = (ws: Workspace, action: "edit" | "manage") => (action === "edit" ? ws.role === "owner" || ws.role === "marketer" : ws.role === "owner");

export function useMe() {
  return useQuery({ queryKey: ["me"], queryFn: () => get<Me>("/me"), retry: false });
}

export function useWorkspaces() {
  return useQuery({ queryKey: ["workspaces"], queryFn: () => get<{ workspaces: Workspace[] }>("/workspaces").then((r) => r.workspaces) });
}

// The workspace's one shared draft (B152). Every save names the revision it started from.
export function useDraft() {
  const { path } = useWorkspace();
  const qc = useQueryClient();
  const key = ["draft", path];
  const query = useQuery({ queryKey: key, queryFn: () => get<Draft>(`${path}/draft`) });
  const save = useMutation({
    mutationFn: async (edit: (c: Config) => Config) => {
      const d: Draft = query.data ?? (await get<Draft>(`${path}/draft`));
      return call<Draft>("PUT", `${path}/draft`, { config: edit(structuredClone(d.config)), revision: d.revision });
    },
    onSuccess: (d) => qc.setQueryData(key, d),
    onError: (err) => {
      if (err instanceof ApiFailure && err.status === 409) qc.invalidateQueries({ queryKey: key });
      showError(err);
    },
  });
  return { ...query, save };
}

export function showError(err: unknown) {
  if (err instanceof ApiFailure) {
    toast.error(err.message, err.issues.length ? { description: err.issues.map((i) => `${i.path}: ${i.message}`).join("\n") } : {});
  } else toast.error((err as Error).message);
}
