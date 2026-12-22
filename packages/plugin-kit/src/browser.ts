import type { RoutedEvent } from "./destination.js";
import { e164Plain, eventCountry, normalise, rewrite, type Hashed } from "./pii.js";

// What a browser part does on the page. load runs once, before the first event the destination
// may have (B51). consent runs on every answer once loaded, so a vendor tag stops its own events
// on a withdrawal (B55). send throws if the vendor refused the event.
export type BrowserPart<S = any> = {
  load?(settings: S): void | Promise<void>;
  consent?(allowed: boolean, settings: S): void;
  send(event: RoutedEvent, settings: S): Promise<void>;
};

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");

// The hashed paths of a mapped payload, hashed on the page before the vendor tag sees them (B46).
// A phone is kept only when already international, since the page has no country metadata.
export async function hashOnPage(payload: unknown, hashed: readonly Hashed[], event: RoutedEvent): Promise<void> {
  const country = eventCountry(event);
  await rewrite(payload, hashed, async (v, kind) => {
    const n = normalise(kind, v, country, e164Plain);
    return n === undefined ? undefined : hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(n)));
  });
}

// A vendor script loaded once, with its host declared by the module for CSP (D16).
export function loadScript(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.async = true;
    s.src = src;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error(`could not load ${src}`));
    document.head.appendChild(s);
  });
}

type Parts = Record<string, BrowserPart>;

// Parts are served before the SDK core, which finds them here (prd/decisions.md, D16).
export function register(name: string, part: BrowserPart): void {
  const g = globalThis as { __fw_parts?: Parts };
  (g.__fw_parts ??= {})[name] = part;
}

export function parts(): Parts {
  return (globalThis as { __fw_parts?: Parts }).__fw_parts ?? {};
}
