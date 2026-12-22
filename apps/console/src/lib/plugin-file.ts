import { ApiFailure, call, type Declared } from "@/lib/api";

// B284: a plugin given as a file. It goes as it is, first to be looked at and then to be added.
// here: the version it would take the place of, and before what that one asked for.
export type Opened = { plugin: { kind: "file" | "tool"; package: string; version: string; integrity: string; manifest: { modules: Declared[] } }; taken?: string; here?: string; before?: { modules: Declared[] } };

async function send<T>(path: string, file: Blob): Promise<T> {
  const res = await fetch(`/api/v1${path}`, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/octet-stream" }, body: file });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiFailure(res.status, data?.error?.message ?? `the server answered ${res.status}`);
  return data as T;
}
export const openFile = (file: Blob) => send<Opened>("/plugins/file/inspect", file);
export async function addFile(file: Blob, seen?: Opened): Promise<Opened> {
  const opened = seen ?? (await openFile(file));
  if (opened.taken) throw new ApiFailure(409, opened.taken);
  await send(`/plugins/file?integrity=${encodeURIComponent(opened.plugin.integrity)}`, file);
  return opened;
}
// The same from a link, which the server reads.
export const openLink = (url: string) => call<Opened>("POST", "/plugins/link/inspect", { url });
export const addLink = (url: string, seen: Opened) => call<unknown>("POST", "/plugins/link", { url, integrity: seen.plugin.integrity });
export const fileUrl = (pkg: string) => `/api/v1/plugins/file?package=${encodeURIComponent(pkg)}`;
export async function readFile(pkg: string): Promise<string> {
  const res = await fetch(fileUrl(pkg), { credentials: "same-origin" });
  if (!res.ok) throw new ApiFailure(res.status, "This tool's file can't be read. It may have been removed.");
  return res.text();
}
