import { useQuery } from "@tanstack/react-query";
import { type Source, get } from "@/lib/api";
import { useWorkspace } from "@/lib/workspace";

export const HOOKS = ["any-webhook", "signed-webhook"];

export const useSources = (refetchInterval?: number) => {
  const { path, ws } = useWorkspace();
  return useQuery({
    queryKey: ["sources", path],
    enabled: ws.role !== "reports",
    queryFn: () => get<{ sources: Source[] }>(`${path}/sources`).then((r) => r.sources),
    ...(refetchInterval && { refetchInterval }),
  });
};
