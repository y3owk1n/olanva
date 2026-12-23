import { useQuery } from "@tanstack/react-query";
import { get, type Overview } from "@/lib/api";

// B243: every workspace of the user's at a glance.
export const useOverview = () =>
  useQuery({
    queryKey: ["overview"],
    queryFn: () => get<{ workspaces: Overview[] }>("/overview").then((r) => r.workspaces),
    refetchInterval: 30_000,
  });
