import { createHmac, timingSafeEqual } from "node:crypto";

export const hmac = (secret: string, data: string | Buffer, encoding: "hex" | "base64") =>
  createHmac("sha256", secret).update(data).digest(encoding);

// Constant time, so a near miss takes as long as a far one.
export function same(a: string, b: string): boolean {
  const [x, y] = [Buffer.from(a), Buffer.from(b)];
  return x.length === y.length && timingSafeEqual(x, y);
}
