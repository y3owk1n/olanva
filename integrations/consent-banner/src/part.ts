import { make, register, surface, type PagePart } from "@olanva/plugin-kit/browser";
import type { Settings } from "./index.js";

// What this browser answered, to which choices, and when.
const KEPT = "ol_choice";
type Kept = { yes: string[]; asked: string[]; at: number };
const MONTH = 30 * 24 * 60 * 60 * 1000;

const STYLE = `
:host { all: initial; position: fixed; z-index: 2147483000; inset: auto auto 20px 20px; }
:host([data-place="right"]) { inset: auto 20px 20px auto; }
:host([data-place="across"]) { inset: auto 0 0 0; width: 100%; }
.card { box-sizing: border-box; width: min(400px, calc(100vw - 24px)); max-height: calc(100dvh - 24px); overflow-y: auto; padding: 20px; border-radius: 16px; background: var(--ground); color: var(--ink); font: 15px/1.5 system-ui, sans-serif; box-shadow: 0 1px 2px rgb(47 36 40 / .12), 0 12px 32px rgb(47 36 40 / .18); animation: in 240ms cubic-bezier(.23, 1, .32, 1); }
:host([data-place="across"]) .card { width: 100%; padding: 20px max(20px, calc(50vw - 560px)); border-radius: 0; box-shadow: 0 -1px 0 var(--line), 0 -8px 32px rgb(47 36 40 / .12); }
@media (min-width: 860px) { :host([data-place="across"]) .card.ask { display: grid; grid-template-columns: minmax(0, 1fr) auto; column-gap: 40px; align-items: center; } :host([data-place="across"]) .ask .acts { margin: 0; } }
@keyframes in { from { opacity: 0; transform: translateY(10px); } }
h2 { margin: 0 0 6px; font: inherit; font-size: 17px; font-weight: 650; }
p { margin: 0; text-wrap: pretty; }
a { color: inherit; text-underline-offset: 3px; }
.acts { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 16px; }
button { box-sizing: border-box; flex: 1 1 auto; min-height: 42px; padding: 8px 16px; border: 1px solid var(--colour); border-radius: 10px; background: var(--colour); color: var(--on-colour); font: inherit; font-weight: 550; cursor: pointer; }
button:hover { opacity: .88; }
button.plain { border-color: var(--edge); background: transparent; color: inherit; }
button.plain:hover { background: var(--line); opacity: 1; }
button:focus-visible, input:focus-visible, a:focus-visible { outline: 3px solid #8fa8c8; outline-offset: 2px; }
ul { margin: 14px 0 0; padding: 0; list-style: none; border-top: 1px solid var(--line); }
li { border-bottom: 1px solid var(--line); }
label { display: flex; gap: 12px; padding: 11px 0; cursor: pointer; }
label.fixed { cursor: default; }
b { display: block; font-weight: 600; }
small { font-size: 14px; opacity: .8; }
input { flex: none; width: 20px; height: 20px; margin: 2px 0 0; accent-color: var(--colour); }
@media (max-width: 480px) { :host, :host([data-place="right"]) { inset: auto 12px 12px 12px; } }
@media (prefers-reduced-motion: reduce) { .card { animation: none; } }`;

const BUTTON = `
:host { all: initial; position: fixed; z-index: 2147482999; inset: auto auto 16px 16px; }
:host([data-place="right"]) { inset: auto 16px 16px auto; }
.card { display: contents; }
button { display: grid; place-items: center; width: 40px; height: 40px; padding: 0; border: 1px solid var(--line); border-radius: 999px; background: var(--ground); color: var(--ink); box-shadow: 0 2px 8px rgb(47 36 40 / .16); cursor: pointer; }
button:hover { background: var(--line); }
button:focus-visible { outline: 3px solid #8fa8c8; outline-offset: 2px; }
svg { width: 20px; height: 20px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }`;
// A shield with a tick.
const SHIELD = ["M12 3l7 3v5c0 4.6-2.9 8.2-7 10-4.1-1.8-7-5.4-7-10V6z", "M9 12l2 2 4-4"];

const ABOUT: Record<string, [name: string, about: string]> = {
  necessary: ["Necessary", "What the site needs to work. Always on."],
  analytics: ["Analytics", "Counting visits and seeing what people use."],
  marketing: ["Marketing", "Ads, and showing them to the right people."],
  personalization: ["Personalization", "Changing what you see here to suit you."],
};

// What the site's own code gets by olanva.plugin("consent-banner", ...), and all the banner above uses.
export type Choice = { id: string; name: string; about: string; refused: boolean };
export type Consent = {
  title: string;
  message: string;
  // refused: their browser says no to it by itself (Global Privacy Control), so it stays off.
  choices: Choice[];
  // What they allowed, or undefined while they haven't been asked or it is time to ask again.
  readonly answer: string[] | undefined;
  // Allows these and refuses the rest.
  choose(ids: string[]): void;
  // Shows the choices again.
  open(): void;
  // Called when it is time to ask or someone opens the choices, in place of the banner.
  onAsk(show: () => void): void;
};

function kept(): Kept | undefined {
  try {
    const k = JSON.parse(localStorage.getItem(KEPT) ?? "null") as Kept | null;
    return k && Array.isArray(k.yes) && Array.isArray(k.asked) ? k : undefined;
  } catch {
    return undefined;
  }
}

// The site's other scripts, marked to wait for the same yes. Each runs once, in the order they are in.
let ran: string[][] = [];
function run(yes: string[]): void {
  for (const old of document.querySelectorAll<HTMLScriptElement>('script[type="text/plain"][data-olanva-needs]')) {
    const needs = old.dataset["olanvaNeeds"]!.split(/[\s,]+/).filter(Boolean);
    if (!needs.length || !needs.every((n) => yes.includes(n))) continue;
    const now = document.createElement("script");
    for (const { name, value } of old.attributes)
      if (name !== "type" && name !== "data-olanva-needs") now.setAttribute(name, value);
    // A script made here is async unless told otherwise.
    now.async = old.hasAttribute("async");
    // A site's rules hide the nonce from its attributes.
    if (old.nonce) now.nonce = old.nonce;
    now.text = old.text;
    old.replaceWith(now);
    ran.push(needs);
  }
}

function draw(c: Consent, s: Settings, choosing: boolean, done: () => void): void {
  const { at, card, show } = surface(STYLE, s);
  if (s.place !== "Bottom left") at.dataset["place"] = s.place === "Bottom right" ? "right" : "across";
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-label", c.title);
  let gone = () => {};
  const say = (ids: string[]) => (c.choose(ids), gone(), done());
  const all = c.choices.map((x) => x.id);
  const button = (text: string, onclick: () => void, className = "") =>
    make("button", text, { type: "button", onclick, className });
  const said = () => {
    const words = make("div");
    const p = make("p", c.message);
    if (s.policy) p.append(" ", make("a", s.policyWords, { href: s.policy }));
    words.append(make("h2", c.title), p);
    return words;
  };
  // Yes and no look the same and stand side by side, as saying no has to be as easy.
  const ask = () => {
    const acts = make("div", undefined, { className: "acts" });
    acts.append(
      button(s.refuse, () => say([])),
      button(s.accept, () => say(all)),
      button(s.choose, () => pick(true), "plain"),
    );
    card.classList.add("ask");
    card.replaceChildren(said(), acts);
  };
  const pick = (focus: boolean) => {
    const row = (x: Pick<Choice, "name" | "about">, input: Partial<HTMLInputElement>) => {
      const li = make("li");
      const label = make("label", undefined, { className: input.disabled ? "fixed" : "" });
      const box = make("input", undefined, { type: "checkbox", ...input });
      const text = make("span");
      text.append(make("b", x.name), make("small", x.about));
      label.append(box, text);
      li.append(label);
      return [li, box] as const;
    };
    const list = make("ul");
    const [name, about] = named(s)("necessary");
    list.append(row({ name, about }, { checked: true, disabled: true })[0]);
    // None is ticked for them.
    const boxes = c.choices.map((x) => {
      const [li, box] = row(x, { checked: !x.refused && !!c.answer?.includes(x.id), disabled: x.refused });
      list.append(li);
      return [x.id, box] as const;
    });
    const acts = make("div", undefined, { className: "acts" });
    // Keeping comes last, where Choose was, so a second click there never allows what nobody ticked.
    acts.append(
      button(s.refuse, () => say([]), "plain"),
      button(s.accept, () => say(all), "plain"),
      button(s.save, () => say(boxes.filter(([, b]) => b.checked).map(([id]) => id))),
    );
    card.classList.remove("ask");
    card.replaceChildren(said(), list, acts);
    if (focus) boxes.find(([, b]) => !b.disabled)?.[1].focus();
  };
  if (choosing) pick(false);
  else ask();
  gone = show();
  if (choosing) card.querySelector<HTMLElement>("input:enabled, button")?.focus();
}

function corner(s: Settings, label: string, open: () => void): () => void {
  const { at, card, show } = surface(BUTTON, s);
  if (s.place === "Bottom right") at.dataset["place"] = "right";
  const b = make("button", undefined, { type: "button", onclick: open, title: label });
  b.setAttribute("aria-label", label);
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  for (const d of SHIELD) {
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", d);
    svg.append(path);
  }
  b.append(svg);
  card.append(b);
  return show();
}

// A choice in the business's own words, as in marketing: Ads, so what you see fits you.
function named(s: Settings): (id: string) => [name: string, about: string] {
  const own = new Map<string, [string, string]>();
  for (const line of (s.names ?? "").split("\n")) {
    const [, id, name, about] = /^\s*([^:]+?)\s*:\s*([^,]+?)\s*(?:,\s*(.*?)\s*)?$/.exec(line) ?? [];
    if (id && name)
      own.set(id.toLowerCase().replace(/[\s-]+/g, "_"), [name, (about ?? "").replace(/^./, (x) => x.toUpperCase())]);
  }
  return (id) => own.get(id) ?? ABOUT[id] ?? [id.replaceAll("_", " ").replace(/^./, (x) => x.toUpperCase()), ""];
}

const part: PagePart<Settings, Consent | undefined> = {
  start(page, s) {
    const asks = page.consent;
    // Consent listens to another banner, so this one stays away.
    if (!asks) return undefined;
    const { purposes } = asks;
    const words = named(s);
    const was = kept();
    const old = !was || Date.now() - was.at > Number.parseInt(s.again) * MONTH;
    let answer = old ? undefined : was.yes.filter((x) => purposes.includes(x));
    // The site's own code, when it draws. up: ours is on the page.
    let show: (() => void) | undefined;
    let ready = false;
    let up = false;
    let hide = () => {};
    const consent: Consent = {
      title: s.title,
      message: s.message,
      choices: purposes.map((id) => ({
        id,
        name: words(id)[0],
        about: words(id)[1],
        refused: asks.refused.includes(id),
      })),
      get answer() {
        return answer;
      },
      choose(ids) {
        const yes = consent.choices.filter((c) => !c.refused && ids.includes(c.id)).map((c) => c.id);
        answer = yes;
        try {
          localStorage.setItem(KEPT, JSON.stringify({ yes, asked: purposes, at: Date.now() } satisfies Kept));
        } catch {
          // storage this browser refuses, so the next page asks again
        }
        const told = asks.answer(yes);
        // A script that ran can't be stopped, so the page starts again without it.
        if (ran.some((needs) => !needs.every((n) => yes.includes(n)))) void told.finally(() => location.reload());
        else run(yes);
      },
      open: () => ask(true),
      onAsk(own) {
        show = own;
        if (ready && !up && due) own();
      },
    };
    const due = !answer || purposes.some((p) => !was!.asked.includes(p));
    const ours = s.show !== "My site's own design";
    const button = () => {
      if (ours && !show && s.reopen !== "A link I add myself") hide = corner(s, s.title, () => ask(true));
    };
    const ask = (again: boolean) => {
      if (show) return show();
      if (!ours || up) return;
      up = true;
      hide();
      draw(consent, s, again, () => {
        up = false;
        button();
      });
    };
    if (answer) void asks.answer(answer);
    document.addEventListener("click", (e) => {
      if (!(e.target instanceof Element) || !e.target.closest('a[href$="#cookie-choices"]')) return;
      e.preventDefault();
      ask(true);
    });
    const go = () => {
      if (answer) run(answer);
      // After the calls the page made while this loaded, one of which may be the site's own onAsk.
      setTimeout(() => {
        ready = true;
        if (due) ask(false);
        else button();
      });
    };
    if (document.readyState === "loading") addEventListener("DOMContentLoaded", go);
    else go();
    return consent;
  },
};

register("consent-banner", part);
