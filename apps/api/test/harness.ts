import { randomBytes } from "node:crypto";
import { createAuth } from "@olanva/auth";
import { catalogue } from "@olanva/catalogue";
import type { Outgoing } from "@olanva/outgoing";
import { freshDatabase, type TestDatabase } from "@olanva/testkit";
import { createApi, Tail } from "../src/index.js";
import type { ApiDeps } from "../src/context.js";

export const ORIGIN = "http://console.test";

export type Client = {
  email: string;
  headers: Record<string, string>;
  get: (path: string) => Promise<{ status: number; body: any; text: string }>;
  post: (path: string, body?: unknown) => Promise<{ status: number; body: any; text: string }>;
  put: (path: string, body?: unknown) => Promise<{ status: number; body: any; text: string }>;
  patch: (path: string, body?: unknown) => Promise<{ status: number; body: any; text: string }>;
  del: (path: string) => Promise<{ status: number; body: any; text: string }>;
};

export async function harness(
  now: () => Date = () => new Date(),
  // How vendors are reached, or anything else the api is given.
  vendor?: typeof fetch | Partial<Outgoing & ApiDeps>,
  plugins?: (db: TestDatabase["db"]) => NonNullable<ApiDeps["plugins"]>,
  index?: ApiDeps["index"],
  remember?: ApiDeps["remember"],
) {
  const t: TestDatabase = await freshDatabase();
  const auth = createAuth({ pool: t.db.$client, secret: randomBytes(32).toString("hex"), baseURL: ORIGIN });
  const secretKey = randomBytes(32);
  const tail = new Tail(t.db);
  const app = createApi({
    db: t.db,
    auth,
    catalogue,
    secretKey,
    publicUrl: ORIGIN,
    collectorUrl: "https://collect.test",
    now,
    tail,
    ...(typeof vendor === "function" ? { fetch: vendor } : vendor),
    ...(plugins && { plugins: plugins(t.db) }),
    ...(index && { index }),
    ...(remember && { remember }),
  });

  const call = (headers: Record<string, string>) => async (method: string, path: string, body?: unknown) => {
    const res = await app.request(path, {
      method,
      headers: { ...headers, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    return { status: res.status, body: json as any, text };
  };
  const client = (email: string, headers: Record<string, string>): Client => {
    const c = call(headers);
    // A draft save without a revision uses the current one, as a client that just loaded it would.
    const put = async (p: string, b?: unknown) => {
      if (p.endsWith("/draft") && b && typeof b === "object" && !("revision" in b))
        b = { ...b, revision: (await c("GET", p)).body?.revision };
      return c("PUT", p, b ?? {});
    };
    return {
      email,
      headers,
      get: (p) => c("GET", p),
      post: (p, b) => c("POST", p, b ?? {}),
      put,
      patch: (p, b) => c("PATCH", p, b ?? {}),
      del: (p) => c("DELETE", p),
    };
  };

  // A user created server-side, as `olanva admin create` does, then signed in over HTTP.
  async function user(name: string, opts: { admin?: boolean; password?: string } = {}): Promise<Client> {
    const email = `${name}-${randomBytes(3).toString("hex")}@shop.example`;
    const password = opts.password ?? randomBytes(16).toString("hex");
    await auth.api.createUser({
      body: { email, password, name, role: opts.admin ? "admin" : "user", data: { emailVerified: true } },
    });
    const res = await app.request("/api/auth/sign-in/email", {
      method: "POST",
      headers: { origin: ORIGIN, "content-type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    if (res.status !== 200) throw new Error(`sign in failed: ${res.status} ${await res.text()}`);
    const cookie = res.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");
    return client(email, { cookie, origin: ORIGIN });
  }

  // A workspace whose owner is a fresh user, with the other members given.
  async function workspace(
    roles: Record<string, { role: "owner" | "marketer" | "privacy" | "viewer" | "reports"; approver?: boolean }> = {},
  ) {
    const admin = await user("admin", { admin: true });
    const created = await admin.post("/api/v1/workspaces", { name: `Shop ${randomBytes(3).toString("hex")}` });
    const ws = created.body.workspace.id as string;
    const out: Record<string, Client> = { owner: admin };
    for (const [name, r] of Object.entries(roles)) {
      const u = await user(name);
      const set = await admin.put(`/api/v1/w/${ws}/members`, {
        email: u.email,
        role: r.role,
        approver: r.approver ?? false,
      });
      if (set.status !== 200) throw new Error(`member ${name}: ${set.text}`);
      out[name] = u;
    }
    return { ws, path: `/api/v1/w/${ws}`, users: out };
  }

  const close = async () => {
    await tail.close();
    await t.drop();
  };
  return { t, app, auth, secretKey, user, workspace, client, tail, close };
}

export const hookConfig = (url = "https://hooks.example/in", extra: Record<string, unknown> = {}) => ({
  v: 1,
  destinations: { hook: { module: "webhook", settings: { url }, ...extra } },
});
