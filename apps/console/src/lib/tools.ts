import { useQuery } from "@tanstack/react-query";
import { type Connection, type Connector, type Listed, type Module, type StoppedTool, get } from "@/lib/api";
import { useWorkspace } from "@/lib/workspace";

export const CATEGORY: Record<Module["category"], string> = {
  ads: "Ad platforms",
  analytics: "Analytics",
  messaging: "Messaging",
  warehouse: "Warehouses",
  other: "CRM and other",
};

// A plugin can add a tool while the console is open (B235), so the list is looked at again after a minute.
const catalogueQuery = {
  queryKey: ["catalogue"],
  queryFn: () => get<{ modules: Module[]; listed: Listed[]; stopped: StoppedTool[] }>("/catalogue"),
  staleTime: 60_000,
};

export function useCatalogue() {
  return useQuery({ ...catalogueQuery, select: (r) => r.modules });
}

// B239: the plugins the index lists that aren't installed here.
export function useListed() {
  return useQuery({ ...catalogueQuery, select: (r) => r.listed });
}

// B242: tools whose plugin is installed but not running.
export function useStopped() {
  return useQuery({ ...catalogueQuery, select: (r) => r.stopped });
}

export function useConnections() {
  const { path } = useWorkspace();
  return useQuery({
    queryKey: ["connections", path],
    queryFn: () => get<{ connections: Connection[] }>(`${path}/connections`).then((r) => r.connections),
  });
}

export const useConnectors = () =>
  useQuery({
    queryKey: ["source-catalogue"],
    queryFn: () => get<{ connectors: Connector[] }>("/api/v1/source-catalogue").then((r) => r.connectors),
  });
