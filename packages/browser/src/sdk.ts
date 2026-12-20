import { createClient, type ClientOptions } from "./client.js";
import { TAGGER_KEY } from "./tagger-session.js";

// Script tag entry, loaded as <path>/v1/sdk.js?k=<write key> (B8). Calls the
// page made before load wait in window.fluxwren as [time, method, ...args].
type Stub = [string, string, ...unknown[]][];
const w = window as unknown as { fluxwren?: Stub | ReturnType<typeof createClient> };
const script = document.currentScript as HTMLScriptElement | null;
// The collector puts the source's settings here when it serves the script.
const injected = "%%FW_CONFIG%%";
const config = (/^%%/.test(injected) ? {} : JSON.parse(injected)) as Pick<ClientOptions, "workspaceId" | "destinations" | "consent" | "rules">;

// B163, B167: a link from the console opens test on URL or the tagger in this tab. The token
// moves from the fragment to this tab's storage at once, so the site's own tags never log it.
function tagging(): boolean {
  try {
    const m = /[#&]fw-tagger=([\w-]+)/.exec(location.hash);
    if (m) {
      sessionStorage.setItem(TAGGER_KEY, JSON.stringify({ token: m[1] }));
      history.replaceState(history.state, "", location.href.split("#")[0]);
    }
    const s = JSON.parse(sessionStorage.getItem(TAGGER_KEY) ?? "null") as { exp?: string } | null;
    if (s?.exp && Date.parse(s.exp) <= Date.now()) sessionStorage.removeItem(TAGGER_KEY);
    else return s !== null;
  } catch {
    // storage this browser refuses
  }
  return false;
}

if (script && !(w.fluxwren && !Array.isArray(w.fluxwren))) {
  const src = new URL(script.src);
  const endpoint = src.pathname.replace(/\/v1\/sdk\.js$/, "");
  if (tagging()) {
    // A dry run: no client, so nothing is sent from this tab. The stub keeps the site's calls harmless.
    const t = document.createElement("script");
    t.src = `${endpoint}/v1/tagger.js`;
    t.nonce = script.nonce ?? "";
    document.head.append(t);
  } else {
    const writeKey = src.searchParams.get("k") ?? "";
    const client = createClient({ ...config, writeKey, endpoint });
    const pending = Array.isArray(w.fluxwren) ? w.fluxwren : [];
    w.fluxwren = client;
    for (const [time, method, ...args] of pending) client.replay(time, method, args);
  }
}
