import { createClient, type ClientOptions } from "./client.js";
import { TAGGER_KEY, type Stored } from "./tagger-session.js";

// Script tag entry, loaded as <path>/v1/sdk.js?k=<write key> (B8). Calls the
// page made before load wait in window.fluxwren as [time, method, ...args].
type Stub = [string, string, ...unknown[]][];
const w = window as unknown as { fluxwren?: Stub | ReturnType<typeof createClient> };
const script = document.currentScript as HTMLScriptElement | null;
// The collector puts the source's settings here when it serves the script.
const injected = "%%FW_CONFIG%%";
const config = (/^%%/.test(injected) ? {} : JSON.parse(injected)) as Pick<ClientOptions, "workspaceId" | "destinations" | "consent" | "rules" | "formFields">;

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
    const r = await fetch(`${endpoint}/v1/tagger/session`, { method: "POST", credentials: "omit", headers: { "content-type": "application/json" }, body: JSON.stringify({ token }) });
    if (!r.ok) return false;
    const { secret, expiresAt } = (await r.json()) as { secret: string; expiresAt: string };
    sessionStorage.setItem(TAGGER_KEY, JSON.stringify({ secret, exp: expiresAt } satisfies Stored));
    return true;
  } catch {
    return false;
  }
}

if (script && !(w.fluxwren && !Array.isArray(w.fluxwren))) {
  const src = new URL(script.src);
  // The site's own path, or the source's collect host when the script came from there (D4, B229).
  const endpoint = (src.origin === location.origin ? "" : src.origin) + src.pathname.replace(/\/v1\/sdk\.js$/, "");
  const start = () => {
    const writeKey = src.searchParams.get("k") ?? "";
    const client = createClient({ ...config, writeKey, endpoint });
    const pending = Array.isArray(w.fluxwren) ? w.fluxwren : [];
    w.fluxwren = client;
    for (const [time, method, ...args] of pending) client.replay(time, method, args);
  };
  // A dry run: no client, so nothing is sent from this tab. The stub keeps the site's calls harmless.
  const tagger = () => {
    const t = document.createElement("script");
    t.src = `${endpoint}/v1/tagger.js`;
    t.nonce = script.nonce ?? "";
    document.head.append(t);
  };
  const token = /[#&]fw-tagger=([\w-]+)/.exec(location.hash)?.[1];
  if (token) {
    history.replaceState(history.state, "", location.href.split("#")[0]);
    void swap(endpoint, token).then((ok) => (ok ? tagger() : start()));
  } else if (session()) tagger();
  else start();
}
