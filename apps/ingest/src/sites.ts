import { decryptSecrets, encryptSecrets } from "@olanva/config";
import { type OlId, decodeOlId, encodeOlId } from "@olanva/cookies";

// What a link to another domain carries: the visitor's id, their session and their ad clicks, sealed
// so nobody can make one or read it. A page can stay open for hours before its link is clicked.
const PASS_MS = 12 * 60 * 60 * 1000;

export function passOf(key: Buffer, ws: string, id: OlId, now: number): string {
  return encryptSecrets(key, { pass: ws, id: encodeOlId(id), at: String(now) })
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

export function openPass(key: Buffer, ws: string, pass: string, now: number): OlId | undefined {
  try {
    const p = decryptSecrets(key, pass);
    return p["pass"] === ws && Math.abs(now - Number(p["at"])) < PASS_MS ? decodeOlId(p["id"]) : undefined;
  } catch {
    return undefined;
  }
}
