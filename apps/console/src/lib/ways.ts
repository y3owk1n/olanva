import type { SignInWays } from "@olanva/api-types";
import { useQuery } from "@tanstack/react-query";
import { get } from "@/lib/api";

// What this install offers someone who isn't signed in. The usual form shows at once, and gives way when
// it is something else.
export const WAYS = ["sign-in"];
export const useWays = (): SignInWays =>
  useQuery({ queryKey: WAYS, queryFn: () => get<SignInWays>("/api/sign-in"), staleTime: Infinity }).data ?? {
    password: true,
    company: null,
    first: false,
  };
