import { createClient, type ClientOptions } from "./client.js";

// Script tag entry, loaded as <path>/v1/sdk.js?k=<write key> (B8). Calls the
// page made before load wait in window.fluxwren as [time, method, ...args].
type Stub = [string, string, ...unknown[]][];
const w = window as unknown as { fluxwren?: Stub | ReturnType<typeof createClient> };
const script = document.currentScript as HTMLScriptElement | null;
// The collector puts the source's settings here when it serves the script.
const injected = "%%FW_CONFIG%%";
const config = (/^%%/.test(injected) ? {} : JSON.parse(injected)) as Pick<ClientOptions, "workspaceId" | "destinations" | "consent" | "rules">;

if (script && !(w.fluxwren && !Array.isArray(w.fluxwren))) {
  const src = new URL(script.src);
  const writeKey = src.searchParams.get("k") ?? "";
  const client = createClient({ ...config, writeKey, endpoint: src.pathname.replace(/\/v1\/sdk\.js$/, "") });
  const pending = Array.isArray(w.fluxwren) ? w.fluxwren : [];
  w.fluxwren = client;
  for (const [time, method, ...args] of pending) client.replay(time, method, args);
}
