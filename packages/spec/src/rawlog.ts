// Raw log line envelope, fixed from step 1 (prd/architecture.md, Raw log).

// Personal fields lifted out of the event until the tracking plan marks its own (step 6).
export const DEFAULT_PII_PATHS = [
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

export type Anchor = { type: "anonymous_id" | "user_id"; value: string };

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

export function toRawLogLine(
  event: Record<string, unknown> & { messageId: string; anonymousId?: string | undefined; userId?: string | undefined },
  ws: string,
  src: string,
  rcv: string,
  piiPaths: readonly string[] = DEFAULT_PII_PATHS,
): RawLogLine {
  const copy = structuredClone(event);
  const data: Record<string, unknown> = {};
  for (const p of piiPaths) {
    const { found, value } = take(copy, p);
    if (found) data[p] = value;
  }
  const anchor: Anchor =
    event.anonymousId !== undefined
      ? { type: "anonymous_id", value: event.anonymousId }
      : { type: "user_id", value: event.userId! };
  return { v: 1, ws, src, rcv, id: event.messageId, anchor, pii: { enc: "none", data }, event: copy };
}

// The event as received. Needs pii readable, so only for enc "none" until step 9.
export function fromRawLogLine(line: RawLogLine): Record<string, unknown> {
  if (line.pii.enc !== "none") throw new Error(`raw log line ${line.id} is encrypted (${line.pii.enc})`);
  const event = structuredClone(line.event);
  for (const [path, value] of Object.entries(line.pii.data)) {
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
