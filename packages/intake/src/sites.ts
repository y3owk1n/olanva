// B330: a business's sites by who can share a cookie. A shop and its subdomains can, on the shop's own
// domain. Two domains can't, so a visitor's id goes along in the link between them.
export type Family = { domain?: string; hosts: string[] };

const bare = (name: string) => name.replace(/^www\./, "");

// Only a domain that is one of the sites itself is shared on. The parent of two landing pages may
// belong to a host of thousands, and a browser drops a cookie set for one of those.
export function familiesOf(origins: string[]): Family[] {
  const names = [...new Set(origins.flatMap((o) => URL.parse(o)?.hostname ?? []))];
  const roots = [...new Set(names.map(bare))]
    .filter((r) => r.includes(".") && !/^[\d.]+$/.test(r))
    .sort((a, b) => a.length - b.length);
  const out = new Map<string, Family>();
  for (const name of names) {
    const root = roots.find((r) => name === r || name.endsWith(`.${r}`)) ?? name;
    const f = out.get(root) ?? out.set(root, { hosts: [] }).get(root)!;
    f.hosts.push(name);
    if (f.hosts.length > 1) f.domain = root;
  }
  return [...out.values()];
}
