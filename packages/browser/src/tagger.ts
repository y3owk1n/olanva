import { startCodeless, targets, text, typed, type CodelessRule } from "./codeless.js";
import { TAGGER_KEY, type Stored } from "./tagger-session.js";

// Test on URL (B163) and the visual tagger (B167), loaded by sdk.js in place of the client when
// this tab holds a session from the console. Nothing here sends events. The tagger never writes:
// a picked rule goes to the console in its URL fragment, and the signed-in editor adds it there.

type Rule = CodelessRule & { enabled?: boolean };
type Extractor = Rule["properties"][string];
type Session = {
  mode: "test" | "tag";
  expiresAt: string;
  rules: Rule[];
  events: string[];
  event: string | null;
  console: string;
};

const script = document.currentScript as HTMLScriptElement | null;
const src = script ? new URL(script.src) : null;
const endpoint = src
  ? (src.origin === location.origin ? "" : src.origin) + src.pathname.replace(/\/v1\/tagger\.js$/, "")
  : "";

function stored(): Stored | null {
  try {
    return JSON.parse(sessionStorage.getItem(TAGGER_KEY) ?? "null") as Stored | null;
  } catch {
    return null;
  }
}
function end(): void {
  try {
    sessionStorage.removeItem(TAGGER_KEY);
  } catch {
    // nothing stored
  }
}

async function call<T>(path: string, secret: string): Promise<T> {
  const r = await fetch(`${endpoint}/v1/tagger/${path}`, {
    method: "POST",
    credentials: "omit",
    headers: { "content-type": "application/json", authorization: `Bearer ${secret}` },
    body: "{}",
  });
  const json = (await r.json().catch(() => ({}))) as { error?: string };
  if (!r.ok) throw new Error(json.error ?? `The collector answered ${r.status}.`);
  return json as T;
}

// sdk.js swapped the link's token for this session before loading this script.
async function connect(): Promise<Session> {
  const s = stored();
  if (!s) throw new Error("This tab has no tagger session. Open it again from Olanva.");
  return call<Session>("rules", s.secret);
}

// DOM helper. Styles come from one constructed sheet, so a strict style-src still allows them.
type Kid = Node | string | null | undefined | false;
function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Record<string, unknown> = {},
  ...kids: Kid[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v as EventListener);
    else if (k === "class") el.className = String(v);
    else if (k.startsWith("aria-") || k === "role" || k === "for") el.setAttribute(k, String(v));
    else (el as unknown as Record<string, unknown>)[k] = v;
  }
  for (const k of kids) if (k !== null && k !== undefined && k !== false) el.append(k);
  return el;
}

const STYLES = `
:host { all: initial; }
* { box-sizing: border-box; font: 14px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; color: #2f2428; }
.boxes { position: fixed; inset: 0; pointer-events: none; z-index: 2147483646; }
.box { position: fixed; border: 2px solid #7d3150; border-radius: 3px; background: rgb(125 49 80 / 0.08); }
.box.hover { border-style: dashed; }
.box span { position: absolute; left: -2px; bottom: 100%; padding: 1px 6px; border-radius: 3px 3px 0 0; background: #7d3150; color: #fff; font-size: 12px; white-space: nowrap; }
.panel { position: fixed; right: 16px; bottom: 16px; width: min(380px, calc(100vw - 32px)); max-height: calc(100vh - 32px); overflow: auto; z-index: 2147483647;
  background: #fff; border-radius: 16px; box-shadow: 0 0 0 1px rgb(47 36 40 / 0.14), 0 12px 32px rgb(47 36 40 / 0.22); }
header { display: flex; align-items: baseline; gap: 8px; padding: 12px 16px; background: #7d3150; border-radius: 16px 16px 0 0; }
header * { color: #fff; }
header h2 { margin: 0; font-weight: 600; font-size: 15px; flex: 1; }
header small { opacity: 0.85; font-size: 12px; }
.body { padding: 14px 16px 16px; display: grid; gap: 12px; }
p { margin: 0; }
.muted { color: #6a5e64; font-size: 13px; }
.warn { color: #8a5706; font-size: 13px; }
.fault { color: #b32e3f; }
ul, ol { margin: 0; padding: 0; list-style: none; display: grid; gap: 8px; }
li { display: grid; gap: 2px; }
code { font: 12.5px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; word-break: break-all; }
h3 { margin: 0; font-size: 13px; font-weight: 600; }
button { cursor: pointer; border: 1px solid #c4d0dd; background: #fff; border-radius: 10px; padding: 6px 12px; }
button.primary { background: #2f2428; border-color: #2f2428; color: #fff; }
header button { background: transparent; border-color: rgb(255 255 255 / 0.5); padding: 2px 8px; font-size: 13px; }
button:focus-visible, input:focus-visible, select:focus-visible { outline: 2px solid #7d3150; outline-offset: 2px; }
label { display: grid; gap: 4px; font-size: 13px; font-weight: 500; }
details { font-size: 13px; }
summary { cursor: pointer; color: #6a5e64; font-size: 13px; }
details label { margin-top: 8px; }
label.check { display: flex; align-items: center; gap: 6px; font-weight: 400; }
input, select { width: 100%; border: 1px solid #c4d0dd; border-radius: 10px; padding: 6px 10px; background: #fff; }
label.check input { width: auto; }
.row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
`;

function mount(): { root: ShadowRoot; host: HTMLElement } {
  const host = document.createElement("olanva-tagger");
  const root = host.attachShadow({ mode: "open" });
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(STYLES);
    root.adoptedStyleSheets = [sheet];
  } catch {
    root.append(h("style", { textContent: STYLES }));
  }
  document.documentElement.append(host);
  return { root, host };
}

// Outlines drawn over the page in the shadow root, so the page's own styles stay untouched.
function overlay(root: ShadowRoot) {
  const layer = h("div", { class: "boxes", "aria-hidden": "true" });
  root.append(layer);
  let items: { el: Element; label: string; hover?: boolean }[] = [];
  const draw = () => {
    layer.replaceChildren(
      ...items.flatMap(({ el, label, hover }) => {
        const r = el.getBoundingClientRect();
        if (!r.width) return [];
        const box = h("div", { class: hover ? "box hover" : "box" }, label ? h("span", { textContent: label }) : null);
        Object.assign(box.style, {
          left: `${r.left}px`,
          top: `${r.top}px`,
          width: `${r.width}px`,
          height: `${r.height}px`,
        });
        return box;
      }),
    );
  };
  const loop = () => {
    draw();
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  return (next: typeof items) => void (items = next);
}

function minutesLeft(exp: string): string {
  const m = Math.max(0, Math.ceil((Date.parse(exp) - Date.now()) / 60_000));
  return m === 1 ? "1 minute left" : `${m} minutes left`;
}

function shell(root: ShadowRoot, title: string, exp?: string) {
  const time = h("small", { textContent: exp ? minutesLeft(exp) : "" });
  const body = h("div", { class: "body" });
  const close = h("button", {
    type: "button",
    textContent: "Close",
    onclick: () => {
      end();
      location.reload();
    },
  });
  const panel = h(
    "section",
    { class: "panel", "aria-label": `Olanva ${title.toLowerCase()}` },
    h("header", {}, h("h2", { textContent: title }), time, close),
    body,
  );
  root.append(panel);
  if (exp) {
    const tick = setInterval(() => {
      time.textContent = minutesLeft(exp);
      if (Date.parse(exp) > Date.now()) return;
      clearInterval(tick);
      end();
      body.replaceChildren(
        h("p", { role: "alert", textContent: "This session has ended. Open it again from Olanva to carry on." }),
      );
    }, 1000);
  }
  return body;
}

const describe = (v: unknown) => (typeof v === "string" ? JSON.stringify(v) : String(v));

// B163: which draft rules match which elements on this page, and what each would send.
function test(root: ShadowRoot, s: Session): void {
  const body = shell(root, "Try it here", s.expiresAt);
  const draw = overlay(root);
  const rules = s.rules.filter((r) => r.enabled !== false);
  const list = h("ul", { "aria-label": "Rules" });
  const sent = h("ol", { "aria-label": "Would send" });
  body.append(
    h("p", {
      class: "muted",
      textContent: "What you set up, on this page. Nothing is sent from this tab while it is open.",
    }),
    rules.length ? list : h("p", { textContent: "Nothing is set up yet." }),
    h("h3", { textContent: "Would send" }),
    sent,
    h("p", { class: "muted", textContent: "Use the page as a visitor would. What would be sent shows here." }),
  );

  const scan = () => {
    const boxes: { el: Element; label: string }[] = [];
    list.replaceChildren(
      ...rules.map((r) => {
        const t = targets(r);
        const status =
          t === "page"
            ? "Matches this page"
            : t === "dataLayer"
              ? `Waits for the dataLayer event ${r.trigger.on === "dataLayer" ? r.trigger.event : ""}`
              : t === "elsewhere"
                ? "Not for this page"
                : t.length === 0
                  ? "No element on this page matches"
                  : t.length === 1
                    ? "Matches 1 element"
                    : `Matches ${t.length} elements`;
        if (Array.isArray(t)) for (const el of t) boxes.push({ el, label: r.id });
        return h(
          "li",
          { "data-rule": r.id },
          h("span", {}, h("strong", { textContent: r.id }), ` sends ${r.event}`),
          h("span", { class: "muted", textContent: status }),
        );
      }),
    );
    draw(boxes);
  };
  scan();
  let href = location.href;
  let pending = 0;
  new MutationObserver(() => {
    clearTimeout(pending);
    pending = window.setTimeout(scan, 200);
  }).observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["class", "id"],
  });
  setInterval(() => {
    if (location.href === href) return;
    href = location.href;
    scan();
  }, 300);

  // The rules' own engine with a recorder in place of the client.
  startCodeless(rules, {
    track: (rule, event, properties) => {
      const props = Object.entries(properties).map(([k, v]) => `${k} ${describe(v)}`);
      sent.prepend(
        h(
          "li",
          {},
          h("span", {}, h("strong", { textContent: event }), ` from ${rule}`),
          props.length ? h("code", { textContent: props.join(", ") }) : null,
        ),
      );
    },
    identify: (traits) =>
      sent.prepend(h("li", { textContent: `Would link the visitor by their ${Object.keys(traits).join(" and ")}` })),
    identityGranted: () => true,
  });
}

// B167: generated class names change with each deploy of the site, so a rule built on one breaks.
const generated = (token: string) =>
  /^(css|sc|jsx|svelte|emotion|styled|chakra|mui)-/.test(token) ||
  (/\d/.test(token) && /\d{3,}|^_|[a-z][A-Z0-9][a-zA-Z0-9]*\d|[_-][a-zA-Z0-9]{5,}$/.test(token));
// A selector built on generated names or on positions in the page.
const shaky = (sel: string) => sel.includes(":nth-of-type") || sel.split(/[^\w-]+/).some(generated);
const count = (sel: string) => {
  try {
    return document.querySelectorAll(sel).length;
  } catch {
    return 0;
  }
};
const esc = (s: string) => CSS.escape(s);

// A selector for an element: an id, a data attribute, its classes, or its place on the page.
function selectorFor(el: Element): string {
  const tag = el.tagName.toLowerCase();
  if (el.id && !generated(el.id) && count(`#${esc(el.id)}`) === 1) return `#${esc(el.id)}`;
  for (const a of ["data-testid", "data-test", "data-cy", "data-track", "data-action", "name", "aria-label"]) {
    const v = el.getAttribute(a);
    if (v && v.length <= 60 && !generated(v)) return `${tag}[${a}="${v.replace(/["\\]/g, "\\$&")}"]`;
  }
  const classes = [...el.classList];
  const stable = classes.filter((c) => !generated(c));
  const named = stable.length ? stable : classes;
  if (named.length) {
    const short = `${tag}.${named.slice(0, 2).map(esc).join(".")}`;
    return sameWords(el, short, `${tag}.${named.map(esc).join(".")}`);
  }
  return place(el);
}

// One class often styles every button on a site, so Sign in would count as Add to cart. This adds
// what is around the button until only those with its words are left. A link's words are often a
// product's name, so links are narrowed only when others say the same.
function sameWords(el: Element, short: string, full: string): string {
  const words = text(el);
  const all = [...document.querySelectorAll(short)];
  const same = all.filter((x) => text(x) === words);
  if (same.length === all.length || (el.tagName !== "BUTTON" && same.length < 2)) return short;
  const fits = (sel: string) => {
    const found = [...document.querySelectorAll(sel)];
    return found.length === same.length && found.every((x) => text(x) === words);
  };
  if (fits(full)) return full;
  for (let up = el.parentElement; up && up !== document.body; up = up.parentElement) {
    const names = [
      ...(up.id && !generated(up.id) ? [`#${esc(up.id)}`] : []),
      ...[...up.classList].filter((c) => !generated(c)).map((c) => `.${esc(c)}`),
      up.tagName.toLowerCase(),
    ];
    for (const n of names) if (fits(`${n} ${short}`)) return `${n} ${short}`;
  }
  // Nothing sets them apart. A lone button goes by its place, and several stay, as the panel names the rest.
  return el.tagName === "BUTTON" && same.length === 1 ? place(el) : short;
}

// Its place on the page, from the nearest ancestor with an id.
function place(el: Element): string {
  const path: string[] = [];
  let cur: Element | null = el;
  while (cur && cur !== document.documentElement && path.length < 4) {
    if (cur !== el && cur.id && !generated(cur.id)) {
      path.unshift(`#${esc(cur.id)}`);
      break;
    }
    const t = cur.tagName.toLowerCase();
    const same = cur.parentElement ? [...cur.parentElement.children].filter((c) => c.tagName === cur!.tagName) : [];
    path.unshift(same.length > 1 ? `${t}:nth-of-type(${same.indexOf(cur) + 1})` : t);
    cur = cur.parentElement;
  }
  return path.join(" > ");
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "rule";

function encode(x: unknown): string {
  const bytes = new TextEncoder().encode(JSON.stringify(x));
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// B167: pick an element, describe the rule, and finish it in the console.
function tag(root: ShadowRoot, host: HTMLElement, s: Session): void {
  const body = shell(root, s.event ? `Track ${s.event}` : "Track something", s.expiresAt);
  const draw = overlay(root);
  let picking: ((el: Element) => void) | null = null;
  let hovered: Element | null = null;
  let picked: { el: Element; selector: string } | null = null;
  // The others the rule would count too, outlined so nobody has to imagine them.
  let also: Element[] = [];
  const properties: Record<string, Extractor> = {};
  // What was chosen for the picked element, kept while a detail is picked.
  let chosen: Record<string, string | boolean> = {};

  const inside = (e: Event) => e.composedPath().includes(host);
  const under = (e: Event) => (e.target instanceof Element && e.target !== host ? e.target : null);
  addEventListener(
    "pointermove",
    (e) => {
      if (!picking || inside(e)) return;
      hovered = under(e);
      redraw();
    },
    true,
  );
  // While picking, a click selects and does nothing on the page.
  for (const type of ["click", "pointerdown", "mousedown", "pointerup", "mouseup", "submit"]) {
    addEventListener(
      type,
      (e) => {
        if (!picking || inside(e)) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        const el = under(e);
        if (type === "click" && el) {
          const done = picking;
          picking = null;
          hovered = null;
          done(el);
        }
      },
      true,
    );
  }
  addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !picking) return;
    picking = null;
    hovered = null;
    render();
  });

  const redraw = () => {
    const boxes: { el: Element; label: string; hover?: boolean }[] = [];
    if (picked) for (const el of also) if (el !== picked.el) boxes.push({ el, label: "" });
    if (picked) boxes.push({ el: picked.el, label: "Picked" });
    for (const [k, x] of Object.entries(properties)) {
      const el = "selector" in x && x.selector && count(x.selector) ? document.querySelector(x.selector) : null;
      if (el) boxes.push({ el, label: k });
    }
    if (hovered) boxes.push({ el: hovered, label: "", hover: true });
    draw(boxes);
  };

  const pick = (prompt: string, then: (el: Element) => void) => {
    picking = then;
    body.replaceChildren(
      h("p", { role: "status", textContent: prompt }),
      h("p", { class: "muted", textContent: "Your click only picks. Nothing on the page happens. Esc stops." }),
    );
  };

  const pickTarget = () =>
    pick(
      s.event
        ? `Click whatever means ${s.event} here. A button, a link or a form.`
        : "Click the button, link or form you want to track.",
      (el) => {
        if (typed(el) && !el.closest("form"))
          return fail(
            "That is a form field. A rule never reads what visitors type. Pick a button or the form instead.",
          );
        // A field inside a form: the rule waits for the form being sent.
        const target = typed(el) ? el.closest("form")! : el;
        picked = { el: target, selector: selectorFor(target) };
        chosen = {};
        render();
      },
    );

  const pickProperty = () =>
    pick("Click the element whose text to read, such as a price or a product name.", (el) => {
      if (typed(el)) return fail("That is a form field. A rule never reads what visitors type.");
      const selector = selectorFor(el);
      // Named after the element as the site names it, else its first words.
      const named =
        [...el.classList].find((c) => !generated(c)) ??
        (el.id && !generated(el.id) ? el.id : text(el).split(" ").slice(0, 2).join(" "));
      const name = slug(named).replace(/-/g, "_") || "value";
      properties[properties[name] ? `${name}_${Object.keys(properties).length}` : name] = {
        from: "text",
        selector,
        ...(/^\D{0,3}[\d.,\s]+\D{0,3}$/.test(text(el)) && { number: true }),
      };
      render();
    });

  const fail = (message: string) => {
    render();
    body.prepend(h("p", { role: "alert", class: "fault", textContent: message }));
  };

  function render() {
    redraw();
    if (!picked) {
      body.replaceChildren(
        h("p", {
          class: "muted",
          textContent:
            "Click what visitors click, then finish in Olanva. Go to another page first if it isn't on this one. Nothing is sent from this tab.",
        }),
        h(
          "div",
          { class: "row" },
          h("button", { type: "button", class: "primary", textContent: "Start picking", onclick: pickTarget }),
        ),
      );
      return;
    }
    const p = picked;
    const inForm = p.el.matches("form");
    const selector = h("input", { id: "ol-sel", value: p.selector, spellcheck: false, oninput: () => update() });
    const matched = h("p", { class: "muted" });
    const unstable = h("p", { class: "warn" });
    const update = () => {
      const n = count(selector.value);
      also = n ? [...document.querySelectorAll(selector.value)].slice(0, 200) : [];
      redraw();
      const others = [...new Set(also.map((x) => text(x)).filter((t) => t && t !== text(p.el)))];
      matched.textContent =
        n === 1
          ? "Matches only this one on the page."
          : `Matches ${n} on this page. Each of them counts${others.length ? `, such as ${others.slice(0, 2).join(" and ")}` : ""}.`;
      unstable.textContent = shaky(selector.value)
        ? "This may stop working when the site is rebuilt, as it has no lasting name on the page. Your developer can add a data-track attribute to it."
        : "";
    };
    const when = h(
      "select",
      { id: "ol-on" },
      ...(inForm
        ? [h("option", { value: "submit", textContent: "They send the form" })]
        : [h("option", { value: "click", textContent: "They click it" })]),
      h("option", { value: "visible", textContent: "They see it" }),
    );
    const event = h(
      "select",
      { id: "ol-event" },
      ...s.events.map((e) => h("option", { value: e, textContent: e, selected: e === s.event })),
    );
    const name = h("input", { id: "ol-name", value: slug(text(p.el) || s.events[0] || "rule") });
    const here = h("input", { type: "checkbox", id: "ol-here" });
    const props = Object.entries(properties);
    // A form's email field can say who the visitor is (B161). Only its name leaves the page.
    const mail = inForm
      ? [...(p.el as HTMLFormElement).elements].find(
          (x): x is HTMLInputElement =>
            x instanceof HTMLInputElement &&
            /^[\w\-[\].]{1,100}$/.test(x.name) &&
            (x.type === "email" || /e-?mail/i.test(x.name)),
        )
      : undefined;
    const who = h("input", { type: "checkbox", id: "ol-who" });
    for (const f of [selector, when, event, name, here, who]) {
      const box = f instanceof HTMLInputElement && f.type === "checkbox" ? f : null;
      const was = chosen[f.id];
      if (box) box.checked = was === true;
      else if (typeof was === "string") f.value = was;
      f.addEventListener("input", () => void (chosen[f.id] = box ? box.checked : f.value));
    }
    update();
    const what = text(p.el).slice(0, 40);
    body.replaceChildren(
      h("p", {}, "You picked ", h("strong", { textContent: inForm ? "a form" : what || "this" }), "."),
      matched,
      unstable,
      h("label", { for: "ol-on" }, "Count it when", when),
      s.events.length
        ? h("label", { for: "ol-event" }, "Track it as", event)
        : h("p", { class: "fault", textContent: "Add an event to your list in Olanva first." }),
      h("label", { class: "check", for: "ol-here" }, here, `Only on ${location.pathname}`),
      ...(mail
        ? [
            h("label", { class: "check", for: "ol-who" }, who, "Remember them by the email they enter"),
            h("p", { class: "muted", textContent: "Read only when they send the form and allow it." }),
          ]
        : []),
      h("h3", { textContent: "Details to send with it" }),
      props.length
        ? h(
            "ul",
            { "aria-label": "Details" },
            ...props.map(([k, x]) =>
              h("li", {}, h("code", { textContent: `${k} from the text of ${"selector" in x ? x.selector : ""}` })),
            ),
          )
        : h("p", { class: "muted", textContent: "Such as the price or the product's name. Optional." }),
      h(
        "div",
        { class: "row" },
        h("button", { type: "button", textContent: "Add a detail", onclick: pickProperty }),
        h("button", {
          type: "button",
          textContent: "Pick again",
          onclick: () => {
            picked = null;
            pickTarget();
          },
        }),
      ),
      h(
        "details",
        {},
        h("summary", { textContent: "For developers" }),
        h("label", { for: "ol-sel" }, "Element", selector),
        h("label", { for: "ol-name" }, "Rule name", name),
      ),
      h(
        "div",
        { class: "row" },
        h("button", {
          type: "button",
          class: "primary",
          textContent: "Finish in Olanva",
          disabled: s.events.length === 0,
          onclick: () => {
            const url = here.checked ? { url: { path: { op: "equals", value: location.pathname } } } : {};
            const trigger = {
              on: when.value,
              selector: selector.value.trim(),
              ...url,
              ...(mail && who.checked && when.value === "submit" && { identify: { field: mail.name, kind: "email" } }),
            };
            const rule = { event: event.value, trigger, properties, enabled: true };
            // Only the rule leaves this page, never its text or values.
            open(`${s.console}#rule=${encode({ id: slug(name.value), rule })}`, "_blank", "noopener");
          },
        }),
      ),
      h("p", { class: "muted", textContent: "Olanva opens so you can check it and add it." }),
    );
  }
  render();
}

async function main(): Promise<void> {
  if (document.readyState === "loading")
    await new Promise((r) => addEventListener("DOMContentLoaded", r, { once: true }));
  const { root, host } = mount();
  try {
    const s = await connect();
    if (s.mode === "test") test(root, s);
    else tag(root, host, s);
  } catch (e) {
    end();
    shell(root, "Olanva").append(h("p", { role: "alert", class: "fault", textContent: (e as Error).message }));
  }
}

void main();
