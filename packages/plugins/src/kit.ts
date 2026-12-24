import { readdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { gzipSync } from "node:zlib";

// B291, B388: a package of ours as this Olanva runs it, packed to install from its address, so nothing has to be
// published anywhere.

function entry(name: string, body: Buffer): Buffer {
  const head = Buffer.alloc(512);
  head.write(name, 0);
  head.write("0000644\0", 100);
  head.write("0000000\0", 108);
  head.write("0000000\0", 116);
  head.write(`${body.length.toString(8).padStart(11, "0")}\0`, 124);
  // One fixed day, so the same kit is the same file.
  head.write(`${(499162500).toString(8).padStart(11, "0")}\0`, 136);
  head.write("        ", 148);
  head.write("0", 156);
  head.write("ustar\0" + "00", 257);
  head.write(
    `${head
      .reduce((n, b) => n + b, 0)
      .toString(8)
      .padStart(6, "0")}\0 `,
    148,
  );
  return Buffer.concat([head, body, Buffer.alloc((512 - (body.length % 512)) % 512)]);
}

const made = new Map<string, Promise<Buffer>>();
// `main` is the file the package's name leads to, in its dist.
export function packed(main: string): Promise<Buffer> {
  const is = made.get(main) ?? make(dirname(main)).catch((err) => (made.delete(main), Promise.reject(err)));
  made.set(main, is);
  return is;
}
export const packedKit = (): Promise<Buffer> => packed(createRequire(import.meta.url).resolve("@olanva/plugin-kit"));

async function make(dist: string): Promise<Buffer> {
  const {
    scripts: _,
    devDependencies: __,
    private: ___,
    ...pj
  } = JSON.parse(await readFile(join(dist, "../package.json"), "utf8")) as Record<string, unknown>;
  const files = (await readdir(dist)).filter((f) => /(\.m?js|\.d\.m?ts)(\.map)?$/.test(f)).sort();
  const bodies = await Promise.all(files.map(async (f) => entry(`package/dist/${f}`, await readFile(join(dist, f)))));
  return gzipSync(
    Buffer.concat([
      entry("package/package.json", Buffer.from(JSON.stringify(pj, null, 2))),
      ...bodies,
      Buffer.alloc(1024),
    ]),
  );
}
