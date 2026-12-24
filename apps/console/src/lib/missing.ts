import { QueryCache } from "@tanstack/react-query";
import { toast } from "sonner";
import { ApiFailure } from "./api";

// B402: a part of a page that couldn't load would be gone without a word, as if there were nothing in it.
// One notice says so for the whole page, unless the part says it itself, by Failed, FailedPart or this on its read.
export const SAYS_IT = { meta: { saysIt: true } };
const SHOWN = "missing";
const said = new WeakSet<object>();
export const saysIt = (error: unknown) => void (error instanceof Object && said.add(error));

// Why a page has nothing to show, if it has nothing. What was read before stays when a later read fails.
export const lost = (...reads: { data: unknown; error: Error | null }[]) =>
  reads.find((r) => r.data === undefined && r.error)?.error;

const missing = () =>
  queryCache.findAll({ type: "active" }).filter((q) => q.state.status === "error" && q.state.data === undefined);

export const queryCache: QueryCache = new QueryCache({
  onError: (error, q) => {
    // More of a long list, which someone asked for.
    if (q.state.data !== undefined && q.state.fetchMeta?.fetchMore) {
      toast.error("The rest couldn't load. Try again");
      return;
    }
    if (q.meta?.["saysIt"]) return;
    // Under 500 is an answer, such as something they may not see. What was already there stays when a later read fails.
    if (q.state.data !== undefined || (error instanceof ApiFailure && error.status > 0 && error.status < 500)) return;
    // Late enough for the part to have said it.
    setTimeout(() => {
      if (said.has(error) || !missing().some((m) => m.queryHash === q.queryHash)) return;
      toast.error("Part of this page couldn't load", {
        id: SHOWN,
        duration: Infinity,
        action: { label: "Try again", onClick: () => missing().forEach((m) => void m.fetch().catch(() => {})) },
      });
    }, 300);
  },
  onSuccess: () => {
    if (!missing().length) toast.dismiss(SHOWN);
  },
});
