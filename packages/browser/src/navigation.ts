// Runs fn once the page has its content: parsed, then no DOM change for 150ms (2s at most), so
// after a route change the new page is the one read. The returned function runs it at once if
// it has not run, for when the visitor moves on first.
function settled(fn: () => void): () => void {
  let done = false;
  let stop = () => {};
  const finish = () => {
    if (done) return;
    done = true;
    stop();
    fn();
  };
  const run = () => {
    if (done) return;
    let quiet = setTimeout(finish, 150);
    const cap = setTimeout(finish, 2000);
    const mo = new MutationObserver(() => {
      clearTimeout(quiet);
      quiet = setTimeout(finish, 150);
    });
    mo.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
    stop = () => {
      mo.disconnect();
      clearTimeout(quiet);
      clearTimeout(cap);
    };
  };
  if (document.readyState === "loading") addEventListener("DOMContentLoaded", run, { once: true });
  else run();
  return finish;
}

// Calls arrive for the page a visitor is on and for each one after it, in an app that never reloads
// too. What it returns runs once that page has settled, or as the visitor leaves it, while it still
// shows. keyOf says what makes two addresses one page. back is called for one the back button brings back as it
// was left, with nothing loaded again.
export function onPage(keyOf: (u: URL) => string, arrive: () => (() => void) | undefined, back?: () => void): void {
  let last: string | undefined;
  let pending: (() => void) | undefined;
  const visit = () => {
    const key = keyOf(new URL(location.href));
    if (key === last) return;
    last = key;
    const then = arrive();
    pending = then && settled(then);
  };
  visit();
  // Single page apps move with pushState, replaceState and the back button. A call that keeps
  // the address (routers make them on start) leaves the pending read waiting.
  for (const m of ["pushState", "replaceState"] as const) {
    const original = history[m];
    history[m] = function (this: History, ...args: Parameters<History["pushState"]>) {
      const to = args[2] == null ? last : keyOf(new URL(String(args[2]), location.href));
      if (to !== last) pending?.();
      original.apply(this, args);
      visit();
    };
  }
  addEventListener("popstate", () => {
    if (keyOf(new URL(location.href)) !== last) pending?.();
    visit();
  });
  if (back) addEventListener("pageshow", (e) => e.persisted && back());
  // Leaving before the page settles still counts the view.
  addEventListener("pagehide", () => pending?.());
}
