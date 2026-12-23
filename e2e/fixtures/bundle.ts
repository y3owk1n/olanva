import { build } from "esbuild";

// Bundles a browser entry to one IIFE script.
export async function bundle(entry: string): Promise<string> {
  const out = await build({
    entryPoints: [entry],
    bundle: true,
    format: "iife",
    write: false,
    target: "es2022",
    minify: false,
  });
  return out.outputFiles[0]!.text;
}
