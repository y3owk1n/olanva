import { useQuery } from "@tanstack/react-query";
import type { Matched } from "@/components/people-match";
import { get } from "@/lib/api";
import { useWorkspace } from "@/lib/workspace";

export type Why = { kind: "email" | "phone" | "id" | "name" | "browser"; value: string };

export type Alike = { why: Why; a: Matched; b: Matched };

export type Matching = {
  known: number;
  visitors: number;
  emails: number;
  phones: number;
  accounts: number;
  browsers: number;
  several: number;
  apart: number;
  currency: string | null;
  more: number;
  alike: Alike[];
};

export function useMatchingPage() {
  const { path } = useWorkspace();
  return useQuery({
    queryKey: ["matching", path],
    queryFn: () => get<Matching>(`${path}/matching`),
    staleTime: 60_000,
  });
}
