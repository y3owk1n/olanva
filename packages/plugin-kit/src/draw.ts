// For a plugin that shows something on a site (D65, D69). It sits in a shadow root, so the site's styles
// and its own leave each other alone, over everything else and inside whatever window the site has open.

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

export const make = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  text?: string,
  more: Partial<HTMLElementTagNameMap[K]> = {},
): HTMLElementTagNameMap[K] => {
  const el = Object.assign(document.createElement(tag), more);
  if (text !== undefined) el.textContent = text;
  return el;
};

// Keeps it above everything until it is taken away. While the site has a window of its own open, as many
// do for a cart or a thank you, nothing outside that window can be clicked, so it goes inside, and
// back out when that closes.
function keepOnTop(at: HTMLElement): () => void {
  const place = () => {
    const home =
      [...document.querySelectorAll<HTMLDialogElement>("dialog[open]")].filter((d) => d.matches(":modal")).at(-1) ??
      document.body;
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

export type Look = "Light" | "Dark" | "Same as the visitor's device";

// card is .card in your style, and at its :host. The style may use --colour, --on-colour, --ground, --ink,
// --line and --edge. show puts it on the page, and gives what takes it away.
export function surface(
  style: string,
  s: { look: Look; colour: string },
): { at: HTMLElement; card: HTMLElement; show: () => () => void } {
  const at = make("div");
  const root = at.attachShadow({ mode: "open" });
  // Put on by script, which a site that forbids inline styles allows.
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(style);
  root.adoptedStyleSheets = [sheet];
  const card = make("div", undefined, { className: "card" });
  const dark = s.look === "Dark" || (s.look !== "Light" && matchMedia("(prefers-color-scheme: dark)").matches);
  for (const [k, v] of Object.entries({ ...(dark ? DARK : LIGHT), colour: s.colour, "on-colour": readable(s.colour) }))
    card.style.setProperty(`--${k}`, v);
  root.append(card);
  return { at, card, show: () => keepOnTop(at) };
}
