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
