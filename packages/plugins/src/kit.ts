import { readdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { gzipSync } from "node:zlib";

// B291: the kit this Olanva runs, packed for a plugin's author to install from its address, so
// nothing has to be published anywhere.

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

let made: Promise<Buffer> | undefined;
export const packedKit = (): Promise<Buffer> =>
  (made ??= make().catch((err) => ((made = undefined), Promise.reject(err))));

async function make(): Promise<Buffer> {
  const dist = dirname(createRequire(import.meta.url).resolve("@olanva/plugin-kit"));
  const {
    scripts: _,
    devDependencies: __,
    ...pj
  } = JSON.parse(await readFile(join(dist, "../package.json"), "utf8")) as Record<string, unknown>;
  const files = (await readdir(dist)).filter((f) => /\.d?\.?mts$|\.mjs$/.test(f)).sort();
  const bodies = await Promise.all(files.map(async (f) => entry(`package/dist/${f}`, await readFile(join(dist, f)))));
  return gzipSync(
    Buffer.concat([
      entry("package/package.json", Buffer.from(JSON.stringify(pj, null, 2))),
      ...bodies,
      Buffer.alloc(1024),
    ]),
  );
}
