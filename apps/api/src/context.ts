import type { Auth, Sso } from "@olanva/auth";
import type { IpOptions } from "@olanva/cookies";
import { CAN, type Db, type Role, type Room, type Tx } from "@olanva/db";
import type { DestinationModule, SendContext } from "@olanva/plugin-kit";
import type { Loaded, PluginIndex } from "@olanva/plugins";
import type { Remember } from "./remember.js";
import type { Tail } from "./tail.js";

export type ApiDeps = {
  db: Db;
  auth: Auth;
  catalogue: Record<string, DestinationModule<any>>;
  secretKey: Buffer;
  // OLANVA_PUBLIC_URL, the console's origin.
  publicUrl: string;
  // OLANVA_COLLECTOR_URL, for the install page's recipes. Optional.
  collectorUrl?: string;
  now: () => Date;
  // Which proxies to believe about who is asking (OLANVA_TRUSTED_PROXIES).
  ip?: IpOptions;
  // The company's own sign-in, when there is one (D46).
  sso?: Pick<Sso, "name" | "only" | "groups">;
  // How long a sign-in lasts (OLANVA_SESSION_HOURS). One through the company never lasts longer,
  // however often they are here, so the company is asked again. A week by default.
  sessionHours?: number;
  tail: Tail;
  // How long a slow page's answer is kept (B302). Without it, none is.
  remember?: Remember;
  // Whether alert email can be sent (OLANVA_SMTP_URL is set).
  mail?: boolean;
  // OLANVA_METRICS_TOKEN, asked of whoever reads /metrics. Without it there is no such page.
  metricsToken?: string;
  // How often an open live view asks whether its viewer may still see it. 10 seconds by default.
  recheckMs?: number;
  // How what was typed in the console is reached (B390). Tests replace it.
  fetch?: typeof fetch;
  socket?: SendContext["socket"];
  // The room on the server's disk (B392). Without it, nothing is said of it.
  disk?: () => Promise<Room>;
  // OLANVA_ROLLUP_DAYS, the longest window an audience rule may use (B117). 90 by default.
  rollupDays?: number;
  // The plugins this process has loaded (D30), kept in step (B235).
  plugins?: { loaded: Loaded[]; sync: () => Promise<Loaded[]> };
  // The plugin index (D37), when OLANVA_PLUGIN_INDEX names one.
  index?: PluginIndex;
  // The console's built files. Served with index.html for every path the API does not own.
  consoleDir?: string;
};

export type Actor = {
  userId: string;
  email: string;
  instanceAdmin: boolean;
  // Set when the request came with an API key, which is bound to one workspace.
  keyWorkspace?: string;
  // That key only reads the reports (B326).
  keyReports?: true;
};

export type Member = { workspaceId: string; role: Role; approver: boolean };

export type Env = {
  Variables: {
    actor: Actor;
    member: Member;
    // Runs fn in the request's workspace (B140).
    ws: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;
    // The one other site that may show this answer in a page of its own (B337).
    framedBy?: string;
  };
};

export class ApiError extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 404 | 409 | 422 | 429,
    message: string,
    readonly issues?: unknown,
    // For the console to act on, where the words are for people.
    readonly code?: string,
  ) {
    super(message);
  }
}

// What each role may do (D19, B123).
export function need(m: Member, action: keyof typeof CAN): void {
  if (!(CAN[action] as readonly Role[]).includes(m.role)) {
    throw new ApiError(403, `a ${m.role} cannot ${action} in this workspace`);
  }
}

// What a route answers with, held to the shape the console reads it as (D72). A date becomes text on its
// way, and what is undefined is left out.
export type Unsent<T> = T extends string
  ? string extends T
    ? string | Date
    : T
  : T extends (infer U)[]
    ? readonly Unsent<U>[]
    : T extends object
      ? { [K in keyof T]: Unsent<T[K]> | ({} extends Pick<T, K> ? undefined : never) }
      : T;
export const answer = <T>(v: Unsent<T>): Unsent<T> => v;

export function isAdmin(role: string | null | undefined): boolean {
  return (role ?? "").split(",").includes("admin");
}
