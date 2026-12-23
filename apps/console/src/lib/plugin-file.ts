import { useQuery } from "@tanstack/react-query";
import { asksFor, type Permission } from "@olanva/plugin-kit/permissions";
import { ApiFailure, call, type Asked, type InstalledPlugin } from "@/lib/api";

// B284: a plugin given as a file. It goes as it is, first to be looked at and then to be added.
// here: the version it would take the place of. before and allowed: what that one asked for, and had.
export type Opened = {
  plugin: { kind: "file" | "tool"; package: string; version: string; integrity: string; manifest: Asked };
  taken?: string;
  here?: string;
  before?: Asked;
  allowed?: Permission[];
};

async function send<T>(path: string, file: Blob): Promise<T> {
  const res = await fetch(`/api/v1${path}`, {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/octet-stream" },
    body: file,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiFailure(res.status, data?.error?.message ?? `the server answered ${res.status}`);
  return data as T;
}
export const openFile = (file: Blob) => send<Opened>("/plugins/file/inspect", file);
export async function addFile(file: Blob, seen: Opened, allow: Permission[]): Promise<void> {
  if (seen.taken) throw new ApiFailure(409, seen.taken);
  await send(`/plugins/file?integrity=${encodeURIComponent(seen.plugin.integrity)}&allow=${allow.join()}`, file);
}
// One the admin made here is allowed what they gave it, but what they had turned off stays off.
export const ownWork = (seen: Opened): Permission[] => {
  const had = seen.before && asksFor(seen.before.modules);
  return asksFor(seen.plugin.manifest.modules).filter((p) => !had?.includes(p) || seen.allowed?.includes(p));
};
// The same from a link, which the server reads.
export const openLink = (url: string) => call<Opened>("POST", "/plugins/link/inspect", { url });
export const addLink = (url: string, seen: Opened, allow: Permission[]) =>
  call<unknown>("POST", "/plugins/link", { url, integrity: seen.plugin.integrity, allow });
export const fileUrl = (pkg: string) => `/api/v1/plugins/file?package=${encodeURIComponent(pkg)}`;
export async function readFile(pkg: string): Promise<string> {
  const res = await fetch(fileUrl(pkg), { credentials: "same-origin" });
  if (!res.ok) throw new ApiFailure(res.status, "This tool's file can't be read. It may have been removed.");
  return res.text();
}

// Every plugin here, for an admin.
export const usePlugins = (admin: boolean) =>
  useQuery({
    queryKey: ["plugins"],
    queryFn: () => call<{ plugins: InstalledPlugin[]; workspaces: { id: string; name: string }[] }>("GET", "/plugins"),
    enabled: admin,
    // B235: a change loads in seconds, so it looks again until nothing is loading.
    refetchInterval: (q) => (q.state.data?.plugins.some((p) => p.status === "loading") ? 1_500 : false),
  });
