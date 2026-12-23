import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";

// One entry of a tar, as npm pack writes it.
export function entry(name: string, body: string, kind = "0"): Buffer {
  const head = Buffer.alloc(512);
  head.write(name, 0);
  head.write(Buffer.byteLength(body).toString(8).padStart(11, "0"), 124);
  head.write(kind, 156);
  head.write("ustar", 257);
  const data = Buffer.from(body);
  return Buffer.concat([head, data, Buffer.alloc((512 - (data.length % 512)) % 512)]);
}
// A plugin's packed file, by hand, for tests that need many.
export const pack = (files: Record<string, string>): Buffer =>
  gzipSync(
    Buffer.concat([...Object.entries(files).map(([name, body]) => entry(`package/${name}`, body)), Buffer.alloc(1024)]),
  );
// The query that adds a file, allowing what is given.
export const adding = (file: Buffer, allow: string[]) =>
  `/plugins/file?integrity=${encodeURIComponent(integrityOf(file))}&allow=${allow.join()}`;
export const integrityOf = (file: Buffer) => `sha512-${createHash("sha512").update(file).digest("base64")}`;
