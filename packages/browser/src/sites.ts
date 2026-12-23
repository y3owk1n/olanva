// B330: links between a business's domains, which can't share a cookie. sites is every host of it, by
// who can.
const PARAM = "ol_from";
// Long enough for a slow page, and too short for a copied address to be used again.
const FRESH_MS = 2 * 60 * 1000;

const mine = (hosts: string[]) => hosts.includes(location.hostname);

// What a link from another of its domains brought. It leaves the address at once. Taken only when the
// browser says the visitor came from one of those, so nobody else can hand a visitor an id.
export function arrived(sites: string[][] = []): string | undefined {
  const m = new RegExp(`[?&]${PARAM}=([^&#]*)`).exec(location.href);
  if (!m) return undefined;
  const rest = location.href.replace(m[0], "");
  // The first of several is what the ? stood before.
  history.replaceState(
    history.state,
    "",
    m[0][0] === "?" ? rest.slice(0, m.index) + rest.slice(m.index).replace(/^&/, "?") : rest,
  );
  const [, pass, at] = /^(.+)\.([0-9a-z]+)$/.exec(m[1]!) ?? [];
  let from = "";
  try {
    from = new URL(document.referrer).hostname;
  } catch {
    // came from nowhere, or the site before keeps it to itself
  }
  const known = sites.some((hosts) => !mine(hosts) && hosts.includes(from));
  return pass && known && Math.abs(Date.now() - parseInt(at!, 36)) < FRESH_MS ? pass : undefined;
}

// Adds it to a link as it is clicked, and takes it off after, so a copied link never has one.
export function carry(sites: string[][] = [], pass: () => string | undefined): void {
  const others = sites.filter((hosts) => !mine(hosts)).flat();
  if (!others.length) return;
  const onClick = (e: Event) => {
    const p = pass();
    const a = e.composedPath().find((n): n is HTMLAnchorElement => n instanceof HTMLAnchorElement);
    const was = a?.getAttribute("href");
    if (!p || !a || !was || !/^https?:$/.test(a.protocol) || !others.includes(a.hostname)) return;
    const [before, ...after] = a.href.split("#");
    const now = `${before}${before!.includes("?") ? "&" : "?"}${PARAM}=${p}.${Date.now().toString(36)}${after.length ? `#${after.join("#")}` : ""}`;
    a.setAttribute("href", now);
    setTimeout(() => a.getAttribute("href") === now && a.setAttribute("href", was));
  };
  for (const type of ["click", "auxclick"]) addEventListener(type, onClick, true);
}
