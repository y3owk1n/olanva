import type { Money } from "@olanva/api-types";
import { useQuery } from "@tanstack/react-query";
import { get } from "@/lib/api";
import { useWorkspace } from "@/lib/workspace";

export type { Money } from "@olanva/api-types";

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

export function useMoney() {
  const { path } = useWorkspace();
  return useQuery({ queryKey: ["money", path], queryFn: () => get<Money>(`${path}/money`), staleTime: 60_000 });
}
