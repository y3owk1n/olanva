// The same draws each time, so a failure can be looked at again.
function dice(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const START = Date.parse("2026-12-01T00:00:00Z");
// Few people and many events, so devices are shared, accounts meet and choices change.
export function stream(seed: number, n: number) {
  const r = dice(seed);
  const pick = <T>(...l: T[]) => l[Math.floor(r() * l.length)]!;
  const some = (p: number) => r() < p;
  const out: { id: string; body: Record<string, any>; at: Date }[] = [];
  for (let i = 0; i < n; i++) {
    const at = new Date(START + i * 1000);
    const who = Math.floor(r() * 40);
    if (out.length && some(0.03)) {
      out.push({ ...pick(...out), at });
      continue;
    }
    const purposes = pick(["analytics", "marketing"], ["analytics", "marketing"], ["analytics"], [], ["marketing"]);
    const consent = some(0.15)
      ? {}
      : {
          consent: {
            purposes,
            signals: some(0.6) ? { answered: true } : some(0.3) ? { optedOut: ["marketing"], gpc: true } : {},
            ...(some(0.2) && { at: new Date(at.getTime() - r() * 5e6).toISOString() }),
          },
        };
    const email = some(0.7) ? `p${who % 25}@shop.example` : `P${who % 7}@Shop.example`;
    const context: Record<string, any> = {
      ...consent,
      ...(some(0.05) && { ephemeral: true }),
      ...(some(0.3) && {
        campaign: {
          source: pick("news", "ads", "post"),
          ...(some(0.5) && { medium: pick("email", "cpc") }),
          ...(some(0.5) && { name: `c${Math.floor(r() * 4)}` }),
        },
      }),
      ...(some(0.2) && {
        clickIds: { gclid: `g${Math.floor(r() * 9)}` },
        clickSeen: { gclid: at.getTime() - Math.floor(r() * 9e6) },
      }),
      ...(some(0.1) && { traits: { email } }),
      ...(some(0.05) && { externalIds: [{ type: "crm_id", id: `c${who % 11}` }] }),
    };
    const base = {
      ...(some(0.92) && { anonymousId: `a${some(0.9) ? who : who % 5}` }),
      ...(some(0.3) && { userId: `u${who % 20}` }),
      ...(some(0.4) && { timestamp: new Date(at.getTime() - r() * 2e7).toISOString() }),
      context,
    };
    const kind = r();
    const id = `e${i}`;
    if (kind < 0.35)
      out.push({
        id,
        at,
        body: {
          ...base,
          messageId: id,
          type: "page",
          properties: { url: `https://shop.example/?utm_source=${pick("x", "y")}` },
        },
      });
    else if (kind < 0.55)
      out.push({
        id,
        at,
        body: {
          ...base,
          messageId: id,
          type: "identify",
          traits: {
            ...(some(0.8) && { email }),
            plan: pick("free", "pro"),
            ...(some(0.2) && { phone: `+6012345${1000 + (who % 9)}` }),
            address: { city: pick("KL", "JB") },
          },
        },
      });
    else if (kind < 0.58)
      out.push({
        id,
        at,
        body: { ...base, messageId: id, type: "group", groupId: `g${who % 3}`, traits: { name: pick("Acme", "Bolt") } },
      });
    else if (kind < 0.6) out.push({ id, at, body: { ...base, messageId: id, type: "consent" } });
    else if (kind < 0.63)
      out.push({
        id,
        at,
        body: {
          messageId: id,
          type: "track",
          event: "Order Refunded",
          properties: {
            order_id: some(0.9)
              ? (pick(...out.filter((x) => x.body["event"] === "Order Completed"))?.body["properties"].order_id ??
                "none")
              : "none",
          },
          context: {},
        },
      });
    else
      out.push({
        id,
        at,
        body: {
          ...base,
          messageId: id,
          type: "track",
          event: pick("Order Completed", "Product Viewed", "Lead Created"),
          properties: { order_id: `o${i}`, value: Math.floor(r() * 90), currency: pick("USD", "MYR", undefined) },
        },
      });
  }
  return out;
}
