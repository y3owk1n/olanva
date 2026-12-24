// Passes on what pnpm dev's packages print, without the lines that say nothing went wrong. Each prints several on every
// save, and a mistake would be lost among them. A package that had one still says when it is mended.
import { createInterface } from "node:readline";

const nothing =
  /cache bypass, force executing|--preserveWatchOutput|Starting (incremental )?compilation|Change detected in '|Debugger listening|For help, see: https:\/\/nodejs.org|│ gzip:/;
const failing = new Set();
// Ctrl-C reaches this too. It ends when they have.
process.on("SIGINT", () => {});
for await (const line of createInterface({ input: process.stdin })) {
  const [, from, said] = /^(\S*@olanva\/\S+:) (.*)$/.exec(line) ?? [];
  // oxlint-disable-next-line no-control-regex -- colours are control characters
  if (nothing.test(line) || (from && !said.replace(/\x1b\[\d*m/g, "").trim())) continue;
  const errors = /Found (\d+) errors?\. Watching/.exec(line)?.[1];
  if (errors === "0" && !failing.delete(from)) continue;
  if (errors && errors !== "0") failing.add(from);
  console.log(line);
}
