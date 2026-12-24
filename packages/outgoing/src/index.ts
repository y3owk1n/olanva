import { lookup, type LookupAddress } from "node:dns";
import { BlockList, isIP, Socket, type LookupFunction } from "node:net";
import { Agent, buildConnector } from "undici";

// B390: what someone typed in the console, such as a webhook's address, never reaches this machine or the network
// around it, unless whoever runs the server allows it. What the server's own settings name is not held to this.

// This machine, private networks, a cloud's own address for its keys, and what isn't one machine.
const V4: [string, number][] = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 3],
];
const V6: [string, number][] = [
  ["::", 96],
  ["64:ff9b:1::", 48],
  ["2002::", 16],
  ["fc00::", 7],
  ["fe80::", 9],
  ["ff00::", 8],
];
const INSIDE = new BlockList();
for (const [at, bits] of V4) {
  // An IPv4 address written as IPv6 is found by this too.
  INSIDE.addSubnet(at, bits, "ipv4");
  // And one that a network with only IPv6 reaches through its translator.
  INSIDE.addSubnet(`64:ff9b::${at}`, 96 + bits, "ipv6");
}
for (const [at, bits] of V6) INSIDE.addSubnet(at, bits, "ipv6");

export class PrivateAddress extends Error {
  override name = "PrivateAddress";
  constructor(host: string) {
    super(
      `${host} is inside the server's own network. Nothing is sent there unless OLANVA_PRIVATE_HOSTS on the server names it`,
    );
  }
}

const bare = (host: string) =>
  host
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "")
    .toLowerCase();
const family = (ip: string) => (isIP(ip) === 6 ? "ipv6" : "ipv4");

// Whether a host at an address may be reached. allowed is OLANVA_PRIVATE_HOSTS: names, addresses and ranges with
// commas between, or all.
function rule(allowed: string): (host: string, ip: string) => boolean {
  const names = new Set<string>();
  const ranges = new BlockList();
  let all = false;
  for (const one of allowed.split(",").map((s) => bare(s.trim()))) {
    const [at = "", bits, more] = one.split("/");
    const most = isIP(at) === 6 ? 128 : 32;
    if (one === "all") all = true;
    else if (isIP(at) && more === undefined && (bits === undefined || (/^\d{1,3}$/.test(bits) && +bits <= most)))
      ranges.addSubnet(at, bits === undefined ? most : +bits, family(at));
    else if (/^[a-z0-9_]([a-z0-9_.-]*[a-z0-9_])?$/.test(one) && !/^[\d.]+$/.test(one)) names.add(one);
    else if (one)
      throw new Error(
        `OLANVA_PRIVATE_HOSTS takes names, addresses and ranges with commas between, such as n8n, 10.0.0.5, 192.168.1.0/24. It has ${one}`,
      );
  }
  return (host, ip) => all || !INSIDE.check(ip, family(ip)) || names.has(bare(host)) || ranges.check(ip, family(ip));
}

export type Outgoing = {
  fetch: typeof fetch;
  // For what isn't http, such as a database.
  socket: () => Socket;
};

export function outgoing(allowed = ""): Outgoing {
  const may = rule(allowed);
  // A name is judged by where it leads as the connection is made, so it can't lead elsewhere a moment later.
  const look = ((host, options, done) =>
    lookup(host, { ...options, all: true }, (err, found: LookupAddress[]) => {
      if (err) return done(err, []);
      const open = found.filter((a) => may(host, a.address));
      if (!open.length) return done(new PrivateAddress(host), []);
      return options.all ? done(null, open) : done(null, open[0]!.address, open[0]!.family);
    })) as LookupFunction;
  // One that is an address already is never looked up.
  const refused = (host: string) => isIP(bare(host)) && !may(host, bare(host));

  const connect = buildConnector({ lookup: look });
  // Every connection comes through here, each step of a redirect too.
  const agent = new Agent({
    connect: (to, done) => (refused(to.hostname) ? done(new PrivateAddress(to.hostname), null) : connect(to, done)),
  });
  return {
    fetch: async (input, init) => {
      try {
        return await fetch(input, { ...init, dispatcher: agent } as RequestInit);
      } catch (err) {
        const cause = (err as { cause?: unknown }).cause;
        throw cause instanceof PrivateAddress ? cause : err;
      }
    },
    socket: () => {
      const s = new Socket();
      const plain = s.connect.bind(s);
      // As pg asks for it. A path on its own is a file of this machine's.
      s.connect = ((port: number, host?: string) => {
        if (host !== undefined && !refused(host)) return plain({ port, host, lookup: look });
        process.nextTick(() => s.destroy(new PrivateAddress(host ?? "A file")));
        return s;
      }) as typeof s.connect;
      return s;
    },
  };
}
