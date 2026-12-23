import { createClient, type ClientOptions } from "./client.js";
import { TAGGER_KEY, type Stored } from "./tagger-session.js";

// Script tag entry, loaded as <path>/v1/sdk.js?k=<write key> (B8). Calls the
// page made before load wait in window.olanva as [time, method, ...args].
type Stub = [string, string, ...unknown[]][];
const w = window as unknown as { olanva?: Stub | ReturnType<typeof createClient> };
const script = document.currentScript as HTMLScriptElement | null;
// The collector puts the source's settings here when it serves the script.
const injected = "%%OLANVA_CONFIG%%";
const config = (injected.startsWith("%%") ? {} : JSON.parse(injected)) as Pick<
  ClientOptions,
  "workspaceId" | "destinations" | "consent" | "rules" | "plugins" | "formFields" | "sites" | "clicks" | "carry"
>;

const OWN = "ol_own";
function get(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function put(key: string, value: string | null) {
  try {
    value === null ? localStorage.removeItem(key) : localStorage.setItem(key, value);
  } catch {
    // storage this browser refuses
  }
}
// A few seconds in a corner, in a shadow root so the site's styles leave it alone.
function tell(text: string) {
  const show = () => {
    const at = document.createElement("div");
    const p = document.createElement("p");
    p.textContent = text;
    p.setAttribute("role", "status");
    p.style.cssText =
      "all:initial;position:fixed;z-index:2147483647;right:20px;bottom:20px;max-width:300px;padding:14px 18px;border-radius:14px;background:#2f2428;color:#fff;font:15px/1.45 system-ui,sans-serif;box-shadow:0 12px 32px -12px rgb(0 0 0/.5)";
    at.attachShadow({ mode: "open" }).append(p);
    document.body.append(at);
    setTimeout(() => at.remove(), 6_000);
  };
  document.body ? show() : addEventListener("DOMContentLoaded", show);
}

// B163, B167: this tab's tagger session, if it holds one that has not expired.
function session(): boolean {
  try {
    const s = JSON.parse(sessionStorage.getItem(TAGGER_KEY) ?? "null") as Stored | null;
    if (s && Date.parse(s.exp) > Date.now()) return true;
    sessionStorage.removeItem(TAGGER_KEY);
  } catch {
    // storage this browser refuses
  }
  return false;
}

// A console link carries a token in the fragment. It leaves the address at once, so the site's own
// tags never log it, and is swapped for a session. A refused token changes nothing for the visit.
async function swap(endpoint: string, token: string): Promise<boolean> {
  try {
    const r = await fetch(`${endpoint}/v1/tagger/session`, {
      method: "POST",
      credentials: "omit",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token }),
    });
    if (!r.ok) return false;
    const { secret, expiresAt } = (await r.json()) as { secret: string; expiresAt: string };
    sessionStorage.setItem(TAGGER_KEY, JSON.stringify({ secret, exp: expiresAt } satisfies Stored));
    return true;
  } catch {
    return false;
  }
}

if (script && !(w.olanva && !Array.isArray(w.olanva))) {
  const src = new URL(script.src);
  // The site's own path, or the source's collect host when the script came from there (D4, B229).
  const endpoint = (src.origin === location.origin ? "" : src.origin) + src.pathname.replace(/\/v1\/sdk\.js$/, "");
  const begin = () => {
    const writeKey = src.searchParams.get("k") ?? "";
    const client = createClient({ ...config, writeKey, endpoint, pages: script.dataset["pages"] !== "off" });
    const pending = Array.isArray(w.olanva) ? w.olanva : [];
    w.olanva = client;
    for (const [time, method, ...args] of pending) client.replay(time, method, args);
  };
  // B328: Chrome can load a page ahead of a click that never comes, so nothing starts until it is opened.
  const start = () =>
    (document as { prerendering?: boolean }).prerendering
      ? document.addEventListener("prerenderingchange", begin, { once: true })
      : begin();
  // A dry run: no client, so nothing is sent from this tab. The stub keeps the site's calls harmless.
  const tagger = () => {
    const t = document.createElement("script");
    t.src = `${endpoint}/v1/tagger.js`;
    t.nonce = script.nonce ?? "";
    document.head.append(t);
  };
  // B315: one of the shop's own people. This browser is left out from here on, whatever the page calls,
  // until it is asked back in. Told on the page, as nothing else would show it worked.
  const own = /[#&]ol-count=(on|off)\b/.exec(location.hash)?.[1];
  if (own) {
    history.replaceState(history.state, "", location.href.split("#")[0]);
    own === "off" ? put(OWN, "1") : put(OWN, null);
    tell(
      own === "off"
        ? "Olanva won't count this browser on this site."
        : "Olanva counts this browser on this site again.",
    );
  }
  const token = /[#&]ol-tagger=([\w-]+)/.exec(location.hash)?.[1];
  if (token) {
    history.replaceState(history.state, "", location.href.split("#")[0]);
    void swap(endpoint, token).then((ok) => (ok ? tagger() : start()));
  } else if (session()) tagger();
  else if (get(OWN) === null) start();
}
