import type { Issue, PluginOf } from "@olanva/api-types";

export type * from "@olanva/api-types";

export class ApiFailure extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly issues: Issue[] = [],
  ) {
    super(message);
  }
}

// An ad blocker stops any address with "ad" or "ads" as a word in it, and people name their tools
// google-ads. Written with its first letter as a code the word is the same to the server.
const quiet = (path: string) => path.replace(/(?<=[/_-])a(?=ds?(?:[/_?-]|$))/gi, "%61");

// B403: pressing a button twice sends it once. The second press gets the first one's answer.
const sending = new Map<string, Promise<unknown>>();
export function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  if (method !== "POST") return send<T>(method, path, body);
  const key = `${path} ${JSON.stringify(body)}`;
  const first = sending.get(key) as Promise<T> | undefined;
  if (first) return first;
  const now = send<T>(method, path, body).finally(() => sending.delete(key));
  sending.set(key, now);
  return now;
}

async function send<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(quiet(path.startsWith("/api/") ? path : `/api/v1${path}`), {
    method,
    credentials: "same-origin",
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? null : JSON.stringify(body),
  }).catch(() => {
    throw new ApiFailure(
      0,
      navigator.onLine
        ? "The request never left your browser, or Olanva didn't answer. If you use an ad blocker, allow this address in it and try again"
        : "You're offline. Try again once you're back",
    );
  });
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok)
    throw new ApiFailure(
      res.status,
      data?.error?.message ?? data?.message ?? `the server answered ${res.status}`,
      data?.error?.issues ?? [],
    );
  return data as T;
}

export const get = <T>(path: string) => call<T>("GET", path);

export const mayUse = (t: { plugin: PluginOf | null }, workspace: string) =>
  !t.plugin?.workspaces || t.plugin.workspaces.includes(workspace);

// workspaces: the user's own that may use it, or null for every one (B245).
// A plugin's tool is known as package:name. Its name alone is what people see (B359).
export const shortName = (id: string) => id.slice(id.lastIndexOf(":") + 1);
