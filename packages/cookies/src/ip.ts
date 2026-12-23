// Client IP from trusted proxy headers (B21).

type Addr = { v6: boolean; n: bigint };

function parseV4(s: string): bigint | undefined {
  const parts = s.split(".");
  if (parts.length !== 4) return undefined;
  let n = 0n;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p) || Number(p) > 255) return undefined;
    n = (n << 8n) | BigInt(p);
  }
  return n;
}

function parse(raw: string): Addr | undefined {
  let s = raw.trim();
  // [v6]:port, v4:port
  const bracket = /^\[([^\]]+)\](?::\d+)?$/.exec(s);
  if (bracket) s = bracket[1]!;
  else if (/^[\d.]+:\d+$/.test(s)) s = s.slice(0, s.lastIndexOf(":"));
  s = s.replace(/%.*$/, "");
  const v4 = parseV4(s);
  if (v4 !== undefined) return { v6: false, n: v4 };
  if (!s.includes(":")) return undefined;
  // IPv4-mapped IPv6 counts as IPv4.
  const mapped = /^::ffff:([\d.]+)$/i.exec(s);
  if (mapped) {
    const m = parseV4(mapped[1]!);
    return m === undefined ? undefined : { v6: false, n: m };
  }
  const halves = s.split("::");
  if (halves.length > 2) return undefined;
  const groups = (h: string) => (h === "" ? [] : h.split(":"));
  const head = groups(halves[0]!);
  const tail = halves.length === 2 ? groups(halves[1]!) : [];
  const fill = 8 - head.length - tail.length;
  if ((halves.length === 1 && fill !== 0) || fill < 0) return undefined;
  const all = [...head, ...Array<string>(halves.length === 2 ? fill : 0).fill("0"), ...tail];
  let n = 0n;
  for (const g of all) {
    if (!/^[0-9a-f]{1,4}$/i.test(g)) return undefined;
    n = (n << 16n) | BigInt(parseInt(g, 16));
  }
  return { v6: true, n };
}

function format(a: Addr): string {
  if (!a.v6) return [24n, 16n, 8n, 0n].map((s) => ((a.n >> s) & 255n).toString()).join(".");
  const g: string[] = [];
  for (let i = 7; i >= 0; i--) g.push(((a.n >> BigInt(i * 16)) & 0xffffn).toString(16));
  // RFC 5952: the longest run of two or more zero groups becomes ::
  let best = -1;
  let bestLen = 1;
  for (let i = 0; i < 8;) {
    let j = i;
    while (j < 8 && g[j] === "0") j++;
    if (j - i > bestLen) [best, bestLen] = [i, j - i];
    i = j === i ? i + 1 : j;
  }
  if (best < 0) return g.join(":");
  return `${g.slice(0, best).join(":")}::${g.slice(best + bestLen).join(":")}`;
}

function inCidr(a: Addr, cidr: string): boolean {
  const [base, bits] = cidr.split("/");
  const b = parse(base!);
  if (!b || b.v6 !== a.v6) return false;
  const width = a.v6 ? 128 : 32;
  const len = bits === undefined ? width : Number(bits);
  if (!(len >= 0 && len <= width)) return false;
  const shift = BigInt(width - len);
  return a.n >> shift === b.n >> shift;
}

// Whether an address is one of these, each an address or a range.
export function within(ip: string, ranges: string[]): boolean {
  const a = parse(ip);
  return !!a && ranges.some((x) => inCidr(a, x));
}
export const isRange = (s: string) => {
  const [base, bits, more] = s.split("/");
  const a = parse(base ?? "");
  return (
    !!a && more === undefined && (bits === undefined || (/^\d{1,3}$/.test(bits) && Number(bits) <= (a.v6 ? 128 : 32)))
  );
};

// Whose address it is, for counting: an IPv6 home or office has a whole /64 and can use any of it.
export function network(ip: string): string {
  const a = parse(ip);
  return !a || !a.v6 ? ip : format({ v6: true, n: (a.n >> 64n) << 64n });
}

export type IpOptions = {
  // X-Forwarded-For, or a single value header a platform sets such as cf-connecting-ip.
  header?: string;
  // CIDRs of your own proxies, or "all" when every request comes through a platform proxy.
  trusted?: string[] | "all";
};

export function clientIp(
  get: (name: string) => string | undefined,
  peer: string | undefined,
  opts: IpOptions = {},
): string | undefined {
  const header = (opts.header ?? "x-forwarded-for").toLowerCase();
  const trusted = opts.trusted ?? [];
  const isTrusted = (a: Addr) => trusted === "all" || trusted.some((c) => inCidr(a, c));
  const peerAddr = peer === undefined ? undefined : parse(peer);
  const norm = (a: Addr | undefined) => (a ? format(a) : undefined);

  // Headers count only when the hop that sent them is ours.
  if (trusted !== "all" && (!peerAddr || !isTrusted(peerAddr))) return norm(peerAddr);
  const hops = (get(header) ?? "")
    .split(",")
    .map((h) => parse(h))
    .filter((h): h is Addr => h !== undefined);
  if (hops.length === 0) return norm(peerAddr);
  // From the right, the first hop we do not trust is the client.
  for (let i = hops.length - 1; i >= 0; i--) if (!isTrusted(hops[i]!)) return format(hops[i]!);
  return format(hops[0]!);
}
