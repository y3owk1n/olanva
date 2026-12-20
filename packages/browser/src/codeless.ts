// Codeless events (D24): published rules that emit planned events from the page, once per match
// (B160). Never what a visitor types (B161). The one exception is a submit rule's identify field,
// read on submit only and only with the identity purpose granted.

type Props = Record<string, unknown>;
type UrlMatch = { path?: { op: "equals" | "prefix" | "contains"; value: string }; query?: { param: string; value?: string }; regex?: string };
type Extractor =
  | { from: "url"; part: "href" | "path" | "host" | "hash" }
  | { from: "query"; param: string }
  | { from: "text"; selector?: string; number?: boolean }
  | { from: "attribute"; name: string; selector?: string; number?: boolean }
  | { from: "dataLayer"; key: string }
  | { from: "constant"; value: string | number | boolean };
type Trigger =
  | { on: "page"; url: UrlMatch }
  | { on: "click"; selector: string; url?: UrlMatch }
  | { on: "visible"; selector: string; url?: UrlMatch }
  | { on: "submit"; selector: string; url?: UrlMatch; identify?: { field: string; kind: "email" | "phone" } }
  | { on: "dataLayer"; event: string };
export type CodelessRule = { id: string; event: string; trigger: Trigger; properties: Record<string, Extractor> };

export type Emit = {
  track(rule: string, event: string, properties: Props): void;
  identify(traits: Record<string, string>): void;
  identityGranted(): boolean;
};

type Ctx = { el?: Element };

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// E.164 allows 15 digits at most, so a 16-digit card never passes. Shorter cards (Amex is 15)
// pass the Luhn check, which a phone number does only by chance, so 13 to 15 digits that pass it are refused.
function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) d = d * 2 > 9 ? d * 2 - 9 : d * 2;
    sum += d;
  }
  return sum % 10 === 0;
}
const phone = (v: string) => {
  const digits = v.replace(/\D/g, "");
  return /^\+?[\d\s().-]+$/.test(v) && /^\d{6,15}$/.test(digits) && !(digits.length >= 13 && luhn(digits));
};

// A form field, or anything inside an editable region: what a visitor types or chooses.
export const typed = (el: Element) => el.matches("input, textarea, select, option") || (el as HTMLElement).isContentEditable === true;

// An element's text without form fields, editable regions or scripts.
export function text(el: Element): string {
  let out = "";
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const p = n.parentElement;
    if (!p || p.closest("textarea, select, option, script, style, noscript") || p.isContentEditable) continue;
    out += n.nodeValue ?? "";
  }
  return out.replace(/\s+/g, " ").trim().slice(0, 500);
}

function find(selector: string, root: ParentNode = document): Element | null {
  try {
    return root.querySelector(selector);
  } catch {
    return null;
  }
}

function matches(el: Element, selector: string): Element | null {
  try {
    return el.closest(selector);
  } catch {
    return null;
  }
}

function urlMatches(u: UrlMatch | undefined): boolean {
  if (!u) return true;
  const { pathname, search, href } = location;
  if (u.path) {
    const v = u.path.value;
    if (!(u.path.op === "equals" ? pathname === v : u.path.op === "prefix" ? pathname.startsWith(v) : pathname.includes(v))) return false;
  }
  if (u.query) {
    const q = new URLSearchParams(search).get(u.query.param);
    if (q === null || (u.query.value !== undefined && q !== u.query.value)) return false;
  }
  if (u.regex) {
    try {
      if (!new RegExp(u.regex).test(href)) return false;
    } catch {
      return false;
    }
  }
  return true;
}

// B163: where a rule stands on this page, without waiting for its trigger. Test on URL
// highlights the elements. Same matchers as the rules themselves.
export function targets(r: CodelessRule): Element[] | "page" | "dataLayer" | "elsewhere" {
  if (r.trigger.on === "dataLayer") return "dataLayer";
  if (!urlMatches(r.trigger.url)) return "elsewhere";
  if (r.trigger.on === "page") return "page";
  try {
    return [...document.querySelectorAll(r.trigger.selector)].filter((el) => !typed(el));
  } catch {
    return [];
  }
}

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

const toNumber = (s: string) => {
  const n = Number.parseFloat(s.replace(/[^\d.-]/g, ""));
  return Number.isFinite(n) ? n : undefined;
};

const plain = (x: unknown): x is Props => Object.prototype.toString.call(x) === "[object Object]";

function at(o: Props, key: string): unknown {
  let cur: unknown = o;
  for (const k of key.split(".")) cur = plain(cur) || Array.isArray(cur) ? (cur as Props)[k] : undefined;
  return cur;
}

// GTM's model: each push merges into what came before.
function merge(into: Props, from: Props): void {
  for (const [k, v] of Object.entries(from)) {
    if (plain(v) && plain(into[k])) merge(into[k] as Props, v);
    else into[k] = plain(v) ? structuredClone(v) : v;
  }
}

export function startCodeless(rules: CodelessRule[], emit: Emit): void {
  if (rules.length === 0) return;
  const model: Props = {};

  function extract(x: Extractor, ctx: Ctx): unknown {
    switch (x.from) {
      case "url":
        return x.part === "href" ? location.href : x.part === "path" ? location.pathname : x.part === "host" ? location.host : location.hash.slice(1) || undefined;
      case "query":
        return new URLSearchParams(location.search).get(x.param) ?? undefined;
      case "constant":
        return x.value;
      case "dataLayer":
        return at(model, x.key);
      case "text":
      case "attribute": {
        const el = x.selector ? find(x.selector) : ctx.el;
        if (!el || typed(el)) return undefined;
        const raw = x.from === "text" ? text(el) : el.getAttribute(x.name);
        if (raw === null || raw === "") return undefined;
        return x.number ? toNumber(raw) : raw.slice(0, 500);
      }
    }
  }

  function fire(r: CodelessRule, ctx: Ctx): void {
    const properties: Props = {};
    for (const [k, x] of Object.entries(r.properties)) {
      const v = extract(x, ctx);
      if (v !== undefined) properties[k] = v;
    }
    emit.track(r.id, r.event, properties);
  }

  const of = <O extends Trigger["on"]>(on: O) => rules.filter((r): r is CodelessRule & { trigger: Extract<Trigger, { on: O }> } => r.trigger.on === on);

  // dataLayer first, so other triggers read the model as it stands (B165).
  const layer = of("dataLayer");
  const w = window as unknown as { dataLayer?: unknown[] };
  if (layer.length || rules.some((r) => Object.values(r.properties).some((x) => x.from === "dataLayer"))) {
    const dl = (w.dataLayer ??= []);
    const seen = (item: unknown) => {
      if (!plain(item)) return;
      merge(model, item);
      for (const r of layer) if (item["event"] === r.trigger.event) fire(r, {});
    };
    for (const item of dl) seen(item);
    const push = dl.push;
    dl.push = function (this: unknown[], ...items: unknown[]) {
      const out = push.apply(this, items);
      for (const i of items) seen(i);
      return out;
    };
  }

  const pages = of("page");
  if (pages.length) {
    // A page is its address without the fragment, so jumping to an anchor is not a new page.
    const page = (href: string) => href.split("#")[0]!;
    let last = "";
    let pending: (() => void) | undefined;
    // Matched on the URL as it changes, read once that page has settled, or as the visitor
    // leaves it, while it still shows.
    const visit = () => {
      const href = page(location.href);
      if (href === last) return;
      last = href;
      const matched = pages.filter((r) => urlMatches(r.trigger.url));
      pending = matched.length ? settled(() => matched.forEach((r) => fire(r, {}))) : undefined;
    };
    visit();
    // Single page apps move with pushState, replaceState and the back button. A call that keeps
    // the address (routers make them on start) leaves the pending read waiting.
    for (const m of ["pushState", "replaceState"] as const) {
      const original = history[m];
      history[m] = function (this: History, ...args: Parameters<History["pushState"]>) {
        const to = args[2] == null ? last : page(new URL(String(args[2]), location.href).href);
        if (to !== last) pending?.();
        original.apply(this, args);
        visit();
      };
    }
    addEventListener("popstate", () => {
      if (page(location.href) !== last) pending?.();
      visit();
    });
    // Leaving before the page settles still counts the view. Capture runs ahead of the client's flush.
    addEventListener("pagehide", () => pending?.(), { capture: true });
  }

  const clicks = of("click");
  if (clicks.length)
    document.addEventListener(
      "click",
      (e) => {
        const target = e.target instanceof Element ? e.target : null;
        for (const r of clicks) {
          const el = target && matches(target, r.trigger.selector);
          if (el && urlMatches(r.trigger.url)) fire(r, { el });
        }
      },
      true,
    );

  const submits = of("submit");
  if (submits.length)
    document.addEventListener(
      "submit",
      (e) => {
        const form = e.target instanceof Element ? e.target : null;
        for (const r of submits) {
          if (!form || !matches(form, r.trigger.selector) || !urlMatches(r.trigger.url)) continue;
          const id = r.trigger.identify;
          if (id && emit.identityGranted()) {
            const field = (form as HTMLFormElement).elements?.namedItem(id.field);
            // Never a card field, whatever the rule says. The attribute, as browsers blank the property on some types.
            const card = (field as Element | null)?.getAttribute?.("autocomplete")?.toLowerCase().split(/\s+/).some((t) => t.startsWith("cc-"));
            const ok = field instanceof HTMLInputElement && ["email", "tel", "text"].includes(field.type) && !card;
            const value = ok ? field.value.trim() : "";
            if (id.kind === "email" ? EMAIL.test(value) : phone(value)) emit.identify({ [id.kind]: value });
          }
          fire(r, { el: form });
        }
      },
      true,
    );

  const visible = of("visible");
  if (visible.length && "IntersectionObserver" in window) {
    const fired = new WeakMap<Element, Set<string>>();
    const io = new IntersectionObserver(
      (entries) => {
        for (const en of entries) {
          if (!en.isIntersecting) continue;
          const done = fired.get(en.target) ?? new Set<string>();
          fired.set(en.target, done);
          for (const r of visible) {
            if (done.has(r.id) || matches(en.target, r.trigger.selector) !== en.target || !urlMatches(r.trigger.url)) continue;
            done.add(r.id);
            fire(r, { el: en.target });
          }
        }
      },
      { threshold: 0.5 },
    );
    const scan = () => {
      for (const r of visible) {
        try {
          for (const el of document.querySelectorAll(r.trigger.selector)) io.observe(el);
        } catch {
          // a selector this browser cannot read
        }
      }
    };
    scan();
    let pending = false;
    new MutationObserver(() => {
      if (pending) return;
      pending = true;
      setTimeout(() => {
        pending = false;
        scan();
      }, 200);
    }).observe(document.documentElement, { childList: true, subtree: true });
  }
}
