import { MOST_BYTES, PluginError, isPublic } from "./file.js";

// B284: a plugin where its author keeps it, such as a release on GitHub. It is read once, and what
// was read is what is kept.
export async function fetchFile(url: string, fetcher: typeof fetch = fetch): Promise<Buffer> {
  const signal = AbortSignal.timeout(30_000);
  let host = "";
  let res: Response | undefined;
  // Each step of a redirect is held to the same rule, as a release on GitHub takes one.
  for (let at = url, hop = 0; !res; hop++) {
    if (!/^https:\/\//i.test(at) || !URL.canParse(at))
      throw new PluginError(
        hop ? `${host} sends to an address that isn't https` : "Give a link that starts with https",
      );
    const u = new URL(at);
    host = u.host;
    if (!isPublic(u.hostname))
      throw new PluginError(`${host} is an address inside a network, not where a plugin is shared`);
    let got: Response;
    try {
      got = await fetcher(at, { signal, redirect: "manual" });
    } catch (err) {
      throw new PluginError(`${host} can't be reached: ${err instanceof Error ? err.message : String(err)}`);
    }
    const next = got.status >= 300 && got.status < 400 ? got.headers.get("location") : null;
    if (next === null) res = got;
    else if (hop === 5 || !URL.canParse(next, u)) throw new PluginError(`${host} sends elsewhere too many times`);
    else at = new URL(next, u).href;
  }
  if (!res.ok) throw new PluginError(`${host} answered ${res.status}, so there is no file at that link`);
  // A page about the file, not the file.
  if (/^text\/html/i.test(res.headers.get("content-type") ?? ""))
    throw new PluginError("That link opens a page. Use the link of the file itself, ending in .tgz or .json");
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of res.body ?? []) {
    size += part.length;
    if (size > MOST_BYTES) throw new PluginError("A plugin file is at most 5 MB");
    parts.push(part);
  }
  return Buffer.concat(parts);
}
