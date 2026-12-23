import { register, type PagePart } from "@olanva/plugin-kit/browser";
import type { Settings } from "./index.js";

// Set once someone answered or closed it, so they are never asked again.
const DONE = "ol_heard";
const STYLE = `
:host { all: initial; position: fixed; z-index: 2147483000; inset: auto 20px 20px auto; }
:host([data-corner="left"]) { inset: auto auto 20px 20px; }
.card { position: relative; box-sizing: border-box; width: min(340px, calc(100vw - 24px)); padding: 18px; border-radius: 16px; background: var(--ground); color: var(--ink); font: 15px/1.45 system-ui, sans-serif; box-shadow: 0 1px 2px rgb(47 36 40 / .12), 0 12px 32px rgb(47 36 40 / .18); animation: in 240ms cubic-bezier(.23, 1, .32, 1); }
@keyframes in { from { opacity: 0; transform: translateY(10px); } }
p { margin: 0 32px 14px 0; font-weight: 600; }
.list { display: flex; flex-wrap: wrap; gap: 8px; }
button { box-sizing: border-box; min-height: 38px; padding: 7px 14px; border: 1px solid var(--line); border-radius: 999px; background: transparent; color: inherit; font: inherit; font-size: 14px; cursor: pointer; }
.list button { border-color: color-mix(in srgb, var(--colour) 60%, var(--line)); }
.list button:hover { border-color: var(--colour); background: var(--colour); color: var(--on-colour); }
.close:hover { background: var(--line); }
button:focus-visible, input:focus-visible { outline: 3px solid #8fa8c8; outline-offset: 1px; }
.close { position: absolute; top: 10px; right: 10px; display: grid; place-items: center; width: 32px; min-height: 32px; padding: 0; border: 0; font-size: 20px; line-height: 1; }
form { display: flex; gap: 8px; margin-top: 10px; }
input { box-sizing: border-box; flex: 1; min-width: 0; min-height: 38px; padding: 7px 12px; border: 1px solid var(--edge); border-radius: 10px; background: transparent; color: inherit; font: inherit; font-size: 16px; }
form button { border-color: var(--colour); border-radius: 10px; background: var(--colour); color: var(--on-colour); }
form button:hover { opacity: .88; }
@media (max-width: 480px) { :host, :host([data-corner="left"]) { inset: auto 12px 12px auto; } }
@media (prefers-reduced-motion: reduce) { .card { animation: none; } }`;

const LIGHT = { ground: "#fff", ink: "#2f2428", line: "#d9d2d5", edge: "#8f8388" };
const DARK = { ground: "#241c1f", ink: "#fdf7f6", line: "#55474c", edge: "#94868b" };
// Black or white, whichever is easier to read on a colour (WCAG's contrast).
function readable(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? "#000" : "#fff";
}

let here = false;
const once = (set?: true): boolean => {
  if (set) here = true;
  try {
    if (set) localStorage.setItem(DONE, "1");
    return here || localStorage.getItem(DONE) !== null;
  } catch {
    // storage this browser refuses, so only this page knows
    return here;
  }
};
const make = <K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, more: Partial<HTMLElementTagNameMap[K]> = {}): HTMLElementTagNameMap[K] => {
  const el = Object.assign(document.createElement(tag), more);
  if (text !== undefined) el.textContent = text;
  return el;
};
// Keeps it above everything until it is taken away. While the site has a window of its own open, as many
// do for a cart or a thank you, nothing outside that window can be clicked, so it goes inside, and
// back out when that closes.
function keepOnTop(at: HTMLElement): () => void {
  const place = () => {
    const home = [...document.querySelectorAll<HTMLDialogElement>("dialog[open]")].filter((d) => d.matches(":modal")).at(-1) ?? document.body;
    if (at.parentElement === home) return;
    home.append(at);
    if (typeof at.showPopover === "function") {
      at.popover = "manual";
      at.showPopover();
    }
  };
  place();
  const watch = new MutationObserver(place);
  watch.observe(document.documentElement, { subtree: true, childList: true, attributeFilter: ["open"] });
  return () => (watch.disconnect(), at.remove());
}
const shuffled = <T>(list: T[]): T[] => list.map((x) => [Math.random(), x] as const).sort((a, b) => a[0] - b[0]).map(([, x]) => x);

function draw(heard: Heard, s: Settings): void {
  const at = make("div");
  // In a shadow root, so the site's styles and ours leave each other alone. The style is put on by script,
  // which a site that forbids inline styles allows.
  const root = at.attachShadow({ mode: "open" });
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(STYLE);
  root.adoptedStyleSheets = [sheet];
  const card = make("div", undefined, { className: "card" });
  const dark = s.look === "Dark" || (s.look !== "Light" && matchMedia("(prefers-color-scheme: dark)").matches);
  // Set by script, so a site's rules on inline styles don't stop it.
  for (const [k, v] of Object.entries({ ...(dark ? DARK : LIGHT), colour: s.colour, "on-colour": readable(s.colour) })) card.style.setProperty(`--${k}`, v);
  if (s.corner === "Bottom left") at.dataset["corner"] = "left";
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-label", heard.question);
  const close = make("button", "\u00d7", { className: "close", type: "button" });
  close.setAttribute("aria-label", "Close");
  let gone = () => {};
  close.onclick = () => (heard.close(), gone());
  const answer = (text: string) => {
    heard.answer(text);
    const thanks = make("p", heard.thanks);
    thanks.setAttribute("role", "status");
    thanks.style.margin = "0";
    card.replaceChildren(thanks);
    setTimeout(() => gone(), 2_500);
  };
  const list = make("div", undefined, { className: "list" });
  for (const a of heard.answers) list.append(make("button", a, { type: "button", onclick: () => answer(a) }));
  const other = make("button", heard.other, { type: "button" });
  other.onclick = () => {
    const form = make("form");
    const field = make("input", undefined, { maxLength: 80, autocomplete: "off" });
    field.setAttribute("aria-label", heard.other);
    form.append(field, make("button", "\u2192", { type: "submit" }));
    form.lastElementChild!.setAttribute("aria-label", "Send");
    form.onsubmit = (e) => {
      e.preventDefault();
      if (field.value.trim()) answer(field.value);
    };
    other.replaceWith();
    card.append(form);
    field.focus();
  };
  list.append(other);
  card.append(close, make("p", heard.question), list);
  root.append(card);
  gone = keepOnTop(at);
}

// What the site's own code gets by olanva.plugin("how-heard", ...), and all the card above uses.
export type Heard = {
  question: string;
  // In a new order each page.
  answers: string[];
  other: string;
  thanks: string;
  // Answered or closed in this browser before.
  readonly done: boolean;
  // One of the answers or words of their own. Only the first one a browser gives counts.
  answer(text: string): void;
  // They don't want to say, and aren't asked again.
  close(): void;
  // Called when it is time to ask, in place of the card.
  onAsk(show: () => void): void;
};

const part: PagePart<Settings, Heard> = {
  start(page, s) {
    const answers = [...new Set(s.answers.split("\n").map((x) => x.trim()).filter(Boolean))].slice(0, 8);
    // The order or lead the answer is about.
    let of: string | undefined;
    // asked: it is time to. drawn: our card took it.
    let asked = false;
    let time = false;
    let drawn = false;
    let show: (() => void) | undefined;
    const heard: Heard = {
      question: s.question,
      answers: shuffled(answers),
      other: s.other,
      thanks: s.thanks,
      get done() {
        return once();
      },
      answer(text) {
        const said = String(text).trim().slice(0, 80);
        if (!said || once()) return;
        once(true);
        page.track("Heard About Us", { answer: said, ...(!answers.includes(said) && { own: true }), ...(of && { of }) }, { dedupKey: of, quiet: true });
      },
      close: () => void once(true),
      onAsk(own) {
        show = own;
        if (time && !drawn && !once()) own();
      },
    };
    const go = (id?: string) => {
      if (asked || once()) return;
      asked = true;
      of = id;
      // After the calls the page made while this loaded, one of which may be the site's own onAsk.
      setTimeout(() => {
        time = true;
        if (show) show();
        else if (s.show !== "My site's own design") {
          drawn = true;
          draw(heard, s);
        }
      });
    };
    page.onEvent((e) => e.event === s.after && go(e.id));
    if (s.page && (location.pathname + location.search).includes(s.page)) document.body ? go() : addEventListener("DOMContentLoaded", () => go());
    return heard;
  },
};

register("how-heard", part);
