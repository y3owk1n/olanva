import { useSyncExternalStore } from "react";

// B305: light, dark, or as the computer is set. Kept in a cookie, so the page comes from the server
// already in the one they picked and never flashes the other.
export type Look = "system" | "light" | "dark";
export const LOOKS: Record<Look, string> = { system: "Match my computer", light: "Light", dark: "Dark" };

const night = matchMedia("(prefers-color-scheme: dark)");
const told = new Set<() => void>();
const read = (): Look => (/(?:^|; )ol_look=(light|dark)/.exec(document.cookie)?.[1] as Look | undefined) ?? "system";

function apply() {
  const look = read();
  document.documentElement.classList.toggle("light", look === "light");
  document.documentElement.classList.toggle("dark", look === "dark");
  for (const f of told) f();
}
apply();
night.addEventListener("change", apply);
// Another tab may have changed it while this one was away.
document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && apply());

export function setLook(look: Look) {
  document.cookie = `ol_look=${look}; path=/; max-age=${look === "system" ? 0 : 31_536_000}; samesite=lax${location.protocol === "https:" ? "; secure" : ""}`;
  apply();
}

const watch = (f: () => void) => (told.add(f), () => void told.delete(f));
export const useLook = () => useSyncExternalStore(watch, read);
export const useDark = () =>
  useSyncExternalStore(watch, () => read() === "dark" || (read() === "system" && night.matches));
