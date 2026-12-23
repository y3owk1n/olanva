import { useQuery } from "@tanstack/react-query";
import { type Group, get } from "@/lib/api";

export const useGroups = () =>
  useQuery({
    queryKey: ["groups"],
    queryFn: () => get<{ groups: Group[]; company: string | null; loose?: { id: string; name: string }[] }>("/groups"),
  });
