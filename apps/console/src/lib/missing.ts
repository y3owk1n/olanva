import { onlineManager, QueryCache, type Query } from "@tanstack/react-query";
import { toast } from "sonner";
import { ApiFailure } from "./api";
import { when } from "./format";

// B402: a part of a page that couldn't load would be gone without a word, as if there were nothing in it.
// One notice says so for the whole page, unless the part says it itself, by Failed, FailedPart or this on its read.
export const SAYS_IT = { meta: { saysIt: true } };
const SHOWN = "missing";
const said = new WeakSet<object>();
export const saysIt = (error: unknown) => {
  if (error instanceof Object) said.add(error);
  look();
};

// Why a page has nothing to show, if it has nothing. What was read before stays when a later read fails.
export const lost = (...reads: { data: unknown; error: Error | null }[]) =>
  reads.find((r) => r.data === undefined && r.error)?.error;

// Under 500 is an answer, such as something they may not see.
const broken = () =>
  queryCache
    .findAll({ type: "active" })
    .filter(
      ({ state: { status, error } }) =>
        status === "error" && !(error instanceof ApiFailure && error.status > 0 && error.status < 500),
    );
const missing = () => broken().filter((q) => q.state.data === undefined);
// More of a long list that didn't come leaves what is there as it was.
const old = () => broken().filter((q) => q.state.data !== undefined && !q.state.fetchMeta?.fetchMore);
const read = (list: Query[]) => Promise.allSettled(list.map((q) => q.fetch()));

export const queryCache = new QueryCache({
  onError: (_, q) => {
    if (q.state.data !== undefined && q.state.fetchMeta?.fetchMore) toast.error("The rest couldn't load. Try again");
  },
});

const clock = new Intl.DateTimeFormat("en", { timeStyle: "short" });
const from = (at: number) =>
  new Date(at).toDateString() === new Date().toDateString() ? clock.format(at) : when(new Date(at));

let shown = "";
let again: ReturnType<typeof setTimeout> | undefined;
function say() {
  const parts = missing().filter((q) => !q.meta?.["saysIt"] && !said.has(q.state.error!));
  const stale = old();
  // B404: not every page reads again by itself, so this does until it is fresh.
  if (stale.length)
    again ??= setTimeout(() => {
      again = undefined;
      void read(old());
    }, 30_000);
  const since = stale.length ? from(Math.min(...stale.map((q) => q.state.dataUpdatedAt))) : "";
  const now = parts.length ? "part" : !onlineManager.isOnline() ? "offline" : since;
  // Once each, so one that was swiped away stays away.
  if (now === shown) return;
  shown = now;
  const tryAgain = (list: () => Query[]) => ({
    label: "Try again",
    // Pressing it closes the notice, so it is said again if nothing changed.
    onClick: () =>
      void read(list()).then(() => {
        shown = "";
        say();
      }),
  });
  const always = { id: SHOWN, duration: Infinity, description: undefined, action: undefined };
  if (now === "part")
    toast.error("Part of this page couldn't load", { ...always, action: tryAgain(() => [...missing(), ...old()]) });
  else if (now === "offline")
    toast.warning("You're offline", {
      ...always,
      description: "What you see may be old. It catches up by itself once you're back.",
    });
  else if (now)
    toast.warning("This page isn't up to date", {
      ...always,
      description: `Some of what you see is from ${now}. It keeps trying by itself.`,
      action: tryAgain(old),
    });
  else toast.dismiss(SHOWN);
}

// Late enough for a part to have said it, and once for many reads that fail together.
let soon: ReturnType<typeof setTimeout> | undefined;
const look = () =>
  void (soon ??= setTimeout(() => {
    soon = undefined;
    say();
  }, 300));
queryCache.subscribe(look);
onlineManager.subscribe(look);
