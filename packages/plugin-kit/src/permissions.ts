import type { Manifest } from "./manifest.js";

// D42: what a plugin has to be allowed, each on its own and all off until an admin turns it on.
// send: its destinations get events and send them where they say. bring: its sources add data.
// personal: its destinations see who a person is. script: its code loads on the sites.
// Safe in a browser, as the console asks for these.
export const PERMISSIONS = ["send", "bring", "personal", "script"] as const;
export type Permission = (typeof PERMISSIONS)[number];

export function asksFor(modules: Pick<Manifest["modules"][number], "kind" | "personal" | "browser">[]): Permission[] {
  const out = modules.filter((m) => m.kind === "destination");
  const asked = {
    send: out.length > 0,
    bring: out.length < modules.length,
    personal: out.some((m) => m.personal),
    script: modules.some((m) => m.browser),
  };
  return PERMISSIONS.filter((p) => asked[p]);
}
