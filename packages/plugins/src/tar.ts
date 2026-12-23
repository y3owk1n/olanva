import { gunzipSync } from "node:zlib";

// Reads a packed plugin (.tgz): plain files under one folder, which is dropped. A link or any
// other kind of entry is refused, as is a path that leads outside.
const BLOCK = 512;
const MOST = 30 * 1024 * 1024;
const MOST_FILES = 5_000;

const text = (b: Buffer) => b.toString("utf8").replace(/\0.*$/s, "");
const octal = (b: Buffer) => parseInt(text(b).trim() || "0", 8);

export function unpack(tgz: Buffer): Map<string, Buffer> {
  const tar = gunzipSync(tgz, { maxOutputLength: MOST });
  const files = new Map<string, Buffer>();
  let longer: string | undefined;
  for (let at = 0; at + BLOCK <= tar.length;) {
    const head = tar.subarray(at, at + BLOCK);
    // An empty block ends the archive.
    if (head.every((x) => x === 0)) break;
    const size = octal(head.subarray(124, 136));
    if (!Number.isFinite(size) || size < 0 || at + BLOCK + size > tar.length) throw new Error("it is cut short");
    const body = tar.subarray(at + BLOCK, at + BLOCK + size);
    const kind = String.fromCharCode(head[156]!);
    const prefix = text(head.subarray(257, 263)).startsWith("ustar") ? text(head.subarray(345, 500)) : "";
    at += BLOCK + Math.ceil(size / BLOCK) * BLOCK;
    // A path too long for the header comes in an entry before it.
    if (kind === "x") {
      longer = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(body.toString("utf8"))?.[1] ?? longer;
      continue;
    }
    if (kind === "L") {
      longer = text(body);
      continue;
    }
    if (kind === "g") continue;
    const name = longer ?? [prefix, text(head.subarray(0, 100))].filter(Boolean).join("/");
    longer = undefined;
    if (kind === "5") continue;
    if (kind !== "0" && kind !== "\0") throw new Error(`${name} is not a plain file`);
    const parts = name.split("/").slice(1);
    if (!parts.length || parts.some((p) => p === "" || p === "." || p === "..") || /[\\\0]/.test(name))
      throw new Error(`${name} is not a path inside it`);
    if (files.size >= MOST_FILES) throw new Error("it has too many files");
    files.set(parts.join("/"), Buffer.from(body));
  }
  return files;
}
