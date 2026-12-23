import { sha1 } from "./sha1.js";

export { cleanAddress, cleanEvent } from "./address.js";

function format(b: Uint8Array): string {
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

// UUIDv7: 48 bit unix ms, then random (RFC 9562). Event ids sort by time (D8).
export function uuidv7(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  let ms = Date.now();
  for (let i = 5; i >= 0; i--) {
    b[i] = ms % 256;
    ms = Math.floor(ms / 256);
  }
  b[6] = (b[6]! & 0x0f) | 0x70;
  b[8] = (b[8]! & 0x3f) | 0x80;
  return format(b);
}

// UUIDv5 (RFC 9562): SHA-1 of the namespace bytes then the UTF-8 name.
export function uuidv5(name: string, namespace: string): string {
  const ns = namespace.replace(/-/g, "");
  if (!/^[0-9a-f]{32}$/i.test(ns)) throw new Error(`namespace ${namespace} is not a UUID`);
  const nameBytes = new TextEncoder().encode(name);
  const input = new Uint8Array(16 + nameBytes.length);
  for (let i = 0; i < 16; i++) input[i] = parseInt(ns.slice(i * 2, i * 2 + 2), 16);
  input.set(nameBytes, 16);
  const b = sha1(input).slice(0, 16);
  b[6] = (b[6]! & 0x0f) | 0x50;
  b[8] = (b[8]! & 0x3f) | 0x80;
  return format(b);
}

// The id every SDK derives for a business event both sides report (D8, B22,
// B143). Name is the event name, a NUL, then the dedupKey, in UTF-8.
export function deriveEventId(workspaceId: string, eventName: string, dedupKey: string): string {
  return uuidv5(`${eventName}\u0000${dedupKey}`, workspaceId);
}
