export { make, surface, type Look } from "./draw.js";
import type { RoutedEvent } from "./destination.js";
import { e164Plain, eventCountry, normalise, rewrite, type Hashed } from "./pii.js";

// What a browser part does on the page. load runs once, before the first event the destination
// may have (B51). consent runs on every answer once loaded, so a vendor tag stops its own events
// on a withdrawal (B55). send throws if the vendor refused the event.
export type BrowserPart<S = any> = {
  // purposes: what the visitor allows, as a tool may do more with some than others.
  load?(settings: S, purposes: readonly string[]): void | Promise<void>;
  consent?(allowed: boolean, settings: S, purposes: readonly string[]): void;
  send(event: RoutedEvent, settings: S): Promise<void>;
};

// What a source's script does on the page (D60). start runs once a page load, whatever the visitor allowed.
// What it returns is for the site's own code, by olanva.plugin(name, use), so a site can draw in its own
// design whatever the plugin would (D69).
export type PagePart<S = any, Own = unknown> = { start(page: Page, settings: S): Own };

// What it may do there.
export type Page = {
  // An event of this visit. It waits for the visitor's answer on consent like any other.
  // dedupKey: what the vendor calls this one, so hearing of it twice counts once. quiet: for Olanva's
  // own reports, so no tool gets it unless it is set to by name.
  track(
    event: string,
    properties?: Record<string, unknown>,
    opts?: { dedupKey?: string | undefined; quiet?: boolean },
  ): void;
  // Each event the site or a plugin tracks from here on, as it is tracked. id is its event id.
  onEvent(hear: (e: { event: string; id: string; properties: Record<string, unknown> }) => void): void;
  // Who the visitor is, each time they answer: an id that lasts, or undefined for one who allows none or takes it
  // back. For an app that tells of a sale and not of the visit, whose script puts the id on the way there (B373).
  onVisitor(meet: (id: string | undefined) => void): void;
  // Five letters and digits for this page load, short enough to type, to find the visit by later.
  code(): string;
  // Who the visitor says they are. Left out unless they allowed being known, or when it isn't an
  // email or a phone number.
  identify(who: { email?: unknown; phone?: unknown; firstName?: unknown; lastName?: unknown }): void;
  // For the one that asks visitors what they allow (D71). There only while the workspace's Consent is set
  // to hear it from the site. refused: what their browser says no to by itself. answer has to be called on
  // every page, and events wait until it is.
  consent?: { purposes: string[]; refused: string[]; answer(purposes: string[]): Promise<void> };
};

// What an embedded page says to the one it is on. from: the vendor's hosts, *.x for any under x, or self
// for a vendor whose own script says it on the page.
// An iframe is there when it is one on the page itself.
export function onMessage(
  from: readonly string[],
  hear: (data: unknown, frame: HTMLIFrameElement | undefined) => void,
): void {
  addEventListener("message", (e) => {
    const theirs = () => {
      if (!URL.canParse(e.origin)) return false;
      const { protocol, hostname } = new URL(e.origin);
      return (
        protocol === "https:" && from.some((h) => (h.startsWith("*.") ? hostname.endsWith(h.slice(1)) : hostname === h))
      );
    };
    if (!(from.includes("self") && e.origin === location.origin) && !theirs()) return;
    hear(
      e.data,
      [...document.querySelectorAll("iframe")].find((f) => f.contentWindow === e.source),
    );
  });
}

// Which of a vendor's pages an iframe shows, such as acme/30min.
export function framePath(frame: HTMLIFrameElement | undefined): string {
  return frame && URL.canParse(frame.src) ? new URL(frame.src).pathname.replace(/^\/|\/$/g, "") : "";
}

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

type Parts = Record<string, BrowserPart | PagePart>;

// Parts are served before the SDK core, which finds them here (prd/decisions.md, D16).
export function register(name: string, part: BrowserPart | PagePart): void {
  const g = globalThis as { __ol_parts?: Parts };
  (g.__ol_parts ??= {})[name] = part;
}

export function parts(): Parts {
  return (globalThis as { __ol_parts?: Parts }).__ol_parts ?? {};
}
