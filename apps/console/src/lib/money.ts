import { useQuery } from "@tanstack/react-query";
import { get } from "@/lib/api";
import { useWorkspace } from "@/lib/workspace";

const NAMES = new Intl.DisplayNames("en", { type: "currency" });
export const currencyName = (c: string): string => {
  try {
    return NAMES.of(c) ?? c;
  } catch {
    return c; // a word an event sent that is no currency code
  }
};

// As it is said of an amount, such as US dollars.
export const currencyWords = (c: string): string => {
  try {
    return (
      new Intl.NumberFormat("en", { style: "currency", currency: c, currencyDisplay: "name" })
        .formatToParts(2)
        .find((p) => p.type === "currency")?.value ?? c
    );
  } catch {
    return c;
  }
};

// What one of a currency is worth, however little.
export const rate = (n: number, currency: string) =>
  `${currency} ${new Intl.NumberFormat("en", { maximumSignificantDigits: 5 }).format(n)}`;

// D39: what the workspace reports in, what else it is paid in, and what each source charges in.
export type Money = {
  currency: string | null;
  // Chosen by its people, or only the one paid in most.
  chosen: boolean;
  // What is left of 100 once the goods are paid for, when they said (B348).
  margin: number | null;
  ratesOf: string | null;
  used: {
    currency: string;
    orders: number;
    ads: boolean;
    bank: number | null;
    now: number | null;
    own: { since: string | null; worth: number; in: string }[];
  }[];
  // silent: orders that came with an amount and no currency.
  sources: {
    id: string;
    name: string;
    type: "browser" | "server" | "connector";
    module: string | null;
    currency: string | null;
    silent: number;
  }[];
  audiences: string[];
};
export function useMoney() {
  const { path } = useWorkspace();
  return useQuery({ queryKey: ["money", path], queryFn: () => get<Money>(`${path}/money`), staleTime: 60_000 });
}
