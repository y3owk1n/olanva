import type { Auth } from "@olanva/auth";
import { CAN, type Db, type Role, type Tx } from "@olanva/db";
import type { DestinationModule } from "@olanva/destinations";
import type { Loaded, PluginIndex } from "@olanva/plugins";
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
  tail: Tail;
  // Whether alert email can be sent (OLANVA_SMTP_URL is set).
  mail?: boolean;
  // For test sends to vendors (B127). Tests replace it.
  fetch?: typeof fetch;
  // OLANVA_ROLLUP_DAYS, the longest window an audience rule may use (B117). 90 by default.
  rollupDays?: number;
  // The plugins this process has loaded (D30), kept in step (B235), and the npm registry to inspect them in.
  plugins?: { loaded: Loaded[]; sync: () => Promise<Loaded[]>; lockFor: (pkg: string, version: string, integrity: string) => Promise<unknown> };
  registry?: string;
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
};

export type Member = { workspaceId: string; role: Role; approver: boolean };

export type Env = {
  Variables: {
    actor: Actor;
    member: Member;
    // Runs fn in the request's workspace (B140).
    ws: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;
  };
};

export class ApiError extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 404 | 409 | 422,
    message: string,
    readonly issues?: unknown,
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
