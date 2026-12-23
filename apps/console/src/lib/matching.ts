import type { Matching } from "@olanva/api-types";
import { useQuery } from "@tanstack/react-query";
import { get } from "@/lib/api";
import { useWorkspace } from "@/lib/workspace";

export type { Matching, Alike, MatchWhy as Why } from "@olanva/api-types";

export function useMatchingPage() {
  const { path } = useWorkspace();
  return useQuery({
    queryKey: ["matching", path],
    queryFn: () => get<Matching>(`${path}/matching`),
    staleTime: 60_000,
  });
}
