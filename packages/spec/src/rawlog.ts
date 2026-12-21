// Raw log line envelope, fixed from step 1 (prd/architecture.md, Raw log).

// Personal fields always lifted out of the event. The tracking plan marks more (B93).
export const DEFAULT_PII_PATHS = [
  "anonymousId",
  "userId",
  "context.externalIds",
  "context.clickIds",
  "context.cookies",
  "traits.email",
  "traits.phone",
  "traits.name",
  "traits.firstName",
  "traits.lastName",
  "traits.address",
  "context.traits.email",
  "context.traits.phone",
  "context.traits.name",
  "context.traits.firstName",
  "context.traits.lastName",
  "context.traits.address",
  "context.ip",
] as const;

// The identifier whose key encrypts the line (D12). From step 9 value is its hash, never the
// identifier itself, and type is any identifier type.
export type Anchor = { type: string; value: string };

export type Pii =
  | { enc: "none"; data: Record<string, unknown> }
  | { enc: "aes-256-gcm"; kid: string; iv: string; ct: string };

export type RawLogLine = {
  v: 1;
  ws: string;
  src: string;
  rcv: string;
  id: string;
  anchor: Anchor;
  pii: Pii;
  event: Record<string, unknown>;
};

function take(obj: Record<string, unknown>, path: string): { found: boolean; value: unknown } {
  const keys = path.split(".");
  let cur: unknown = obj;
  for (const k of keys.slice(0, -1)) {
    if (typeof cur !== "object" || cur === null) return { found: false, value: undefined };
    cur = (cur as Record<string, unknown>)[k];
  }
  const last = keys.at(-1)!;
  if (typeof cur !== "object" || cur === null || !(last in cur)) return { found: false, value: undefined };
  const value = (cur as Record<string, unknown>)[last];
  delete (cur as Record<string, unknown>)[last];
  return { found: true, value };
}

// The line with its personal fields in the clear. The collector seals them before it is kept.
export function toRawLogLine(
  event: Record<string, unknown> & { messageId: string },
  ws: string,
  src: string,
  rcv: string,
  anchor: Anchor,
  piiPaths: readonly string[] = DEFAULT_PII_PATHS,
): RawLogLine {
  const copy = structuredClone(event);
  const data: Record<string, unknown> = {};
  for (const p of piiPaths) {
    const { found, value } = take(copy, p);
    if (found) data[p] = value;
  }
  return { v: 1, ws, src, rcv, id: event.messageId, anchor, pii: { enc: "none", data }, event: copy };
}

// The aad a line's sealed fields are bound to.
export const lineAad = (line: Pick<RawLogLine, "ws" | "id">) => `${line.ws}\n${line.id}`;

// The event as received, given its personal fields: the line's own when not sealed, else what
// unsealing gave. Without them the paths are left out (B93).
export function fromRawLogLine(line: RawLogLine, data?: Record<string, unknown>): Record<string, unknown> {
  const event = structuredClone(line.event);
  for (const [path, value] of Object.entries(line.pii.enc === "none" ? line.pii.data : (data ?? {}))) {
    const keys = path.split(".");
    let cur = event;
    for (const k of keys.slice(0, -1)) {
      if (typeof cur[k] !== "object" || cur[k] === null) cur[k] = {};
      cur = cur[k] as Record<string, unknown>;
    }
    cur[keys.at(-1)!] = value;
  }
  return event;
}
