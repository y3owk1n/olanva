import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { createApi, Tail } from "@olanva/api";
import { createAuth, firstCode } from "@olanva/auth";
import { asSystem, members, sourceState, workspaces, type Role } from "@olanva/db";
import { catalogue } from "@olanva/catalogue";
import { createIngest } from "@olanva/ingest";
import { Plugins } from "@olanva/plugins";
import { freshBucket, freshDatabase, seedSource, testS3 } from "@olanva/testkit";
import {
  deliverDue,
  evaluateAudiences,
  flushRawLog,
  pullSources,
  routeBatch,
  runPrivacy,
  runReplay,
  runWarehouses,
  VersionCache,
} from "@olanva/worker";

const consoleDir = fileURLToPath(new URL("../../apps/console/dist", import.meta.url));

async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const port = (s.address() as AddressInfo).port;
  await new Promise((r) => s.close(r));
  return port;
}

// The api serving the built console on one origin, as in production, with an in-process collector and worker.
// vendorFetch: how the api and worker reach vendors, so a test can stand one in.
// company: the name of a company people sign in through, only as far as the pages show.
export async function startConsole(vendorFetch?: typeof fetch, company?: string) {
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const t = await freshDatabase();
  const auth = createAuth({ pool: t.db.$client, secret: randomBytes(32).toString("hex"), baseURL: url });
  const secretKey = randomBytes(32);
  const tail = new Tail(t.db);
  // The api's clock, moved forward by advance() to see what time does.
  let offset = 0;
  const now = () => new Date(Date.now() + offset);
  // The collector runs in process. Its public address is only shown, as webhook addresses (D27).
  const collectorUrl = "https://collect.shop.example";
  // The worker here shares this process, so what the api loads it sends with.
  const pluginDir = await mkdtemp(join(tmpdir(), "olanva-e2e-plugins-"));
  const plugins = new Plugins(t.db, { dir: pluginDir });
  const app = createApi({
    db: t.db,
    plugins,
    auth,
    catalogue,
    secretKey,
    publicUrl: url,
    now,
    tail,
    consoleDir,
    collectorUrl,
    ...(vendorFetch && { fetch: vendorFetch }),
    ...(company && { sso: { name: company, only: false, groups: "groups" } }),
  });
  const server = serve({ fetch: app.fetch, port, hostname: "127.0.0.1" });
  await new Promise((r) => server.once("listening", r));
  const ingest = createIngest(t.db, { secretKey });
  // An app calling a webhook address the console showed.
  const hook = (address: string, headers: Record<string, string>, body: string) =>
    ingest.request(new URL(address).pathname, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body,
    });

  const ask = (path: string) => ingest.request(path);

  async function user(name: string, opts: { admin?: boolean } = {}) {
    const email = `${name}-${randomBytes(3).toString("hex")}@shop.example`;
    const password = randomBytes(12).toString("hex");
    const r = await auth.api.createUser({ body: { email, password, name, role: opts.admin ? "admin" : "user" } });
    return { id: r.user.id, email, password };
  }

  async function workspace(
    name: string,
    people: [{ id: string }, Role, boolean?][],
    opts: { approvals?: "off" | "all" | "protected" } = {},
  ) {
    return asSystem(t.db, async (tx) => {
      const [w] = await tx
        .insert(workspaces)
        .values({ name, ...opts })
        .returning();
      for (const [u, role, approver] of people)
        await tx.insert(members).values({ workspaceId: w!.id, userId: u.id, role, approver: approver ?? false });
      return w!.id;
    });
  }

  async function sources(workspaceId: string, siteOrigin = "https://shop.example") {
    const web = await seedSource(t.db, "browser", [siteOrigin], workspaceId, "web");
    const api = await seedSource(t.db, "server", [], workspaceId, "api");
    const fromWeb = (batch: unknown[], cookie = "") =>
      ingest.request("/v1/batch", {
        method: "POST",
        headers: { origin: siteOrigin, "sec-fetch-site": "same-origin", cookie },
        body: JSON.stringify({ writeKey: web.writeKey, batch }),
      });
    // A consent banner's answer: the cookies it set and the visitor id to track with.
    const consent = async (purposes: string[]) => {
      const r = await ingest.request("/v1/consent", {
        method: "POST",
        headers: { origin: siteOrigin },
        body: JSON.stringify({ writeKey: web.writeKey, purposes, signals: { cmp: "api" } }),
      });
      const cookie = r.headers
        .getSetCookie()
        .map((c) => c.split(";")[0])
        .join("; ");
      return {
        cookie,
        anonymousId: ((await r.json()) as { anonymousId: string }).anonymousId,
        context: { consent: { purposes: ["necessary", ...purposes], signals: { cmp: "api" } } },
      };
    };
    const fromServer = (batch: unknown[]) =>
      ingest.request("/v1/batch", {
        method: "POST",
        headers: { authorization: `Basic ${btoa(`${api.writeKey}:${api.secret}`)}` },
        body: JSON.stringify({ batch }),
      });
    // The browser SDK as the source's pages load it, with the published consent in it.
    const sdk = async () => (await ingest.request(`/v1/sdk.js?k=${web.writeKey}`)).text();
    return { web, api, fromWeb, fromServer, consent, sdk };
  }

  // A site's batch under a write key made in the console.
  const batch = (writeKey: string, origin: string, events: unknown[]) =>
    ingest.request("/v1/batch", {
      method: "POST",
      headers: { origin, "sec-fetch-site": "same-origin" },
      body: JSON.stringify({ writeKey, batch: events }),
    });

  // One pass of the worker: route what is queued, then deliver what is due.
  async function work() {
    const versions = new VersionCache(t.db);
    await versions.refresh();
    await routeBatch({ db: t.db, versions, catalogue, now: () => new Date() });
    await deliverDue({
      db: t.db,
      versions,
      catalogue,
      now: () => new Date(),
      secretKey,
      ...(vendorFetch && { fetch: vendorFetch }),
    });
  }

  // The replays asked for, and the deliveries they queue.
  async function replay() {
    const versions = new VersionCache(t.db);
    bucket ??= await freshBucket(s3);
    while ((await runReplay({ db: t.db, versions, catalogue, now: () => new Date(), s3, bucket })) > 0);
    await work();
  }

  // One pass of the worker's pulls, against a stand-in for the app's API. The lease is cleared
  // first, so each call runs every pull source.
  async function pull(api: typeof fetch) {
    await asSystem(t.db, (tx) => tx.update(sourceState).set({ lastRunAt: null }));
    await pullSources({ db: t.db, now: () => new Date(), secretKey, fetch: api });
  }

  // One pass of the worker's privacy requests, with the raw log written first.
  const s3 = testS3();
  let bucket: string | undefined;
  async function privacy() {
    bucket ??= await freshBucket(s3);
    await flushRawLog({ db: t.db, s3, bucket, instance: "e2e" });
    const versions = new VersionCache(t.db);
    await versions.refresh();
    while (
      (await runPrivacy({
        db: t.db,
        versions,
        catalogue,
        now: () => new Date(),
        secretKey,
        s3,
        bucket,
        ...(vendorFetch && { fetch: vendorFetch }),
      })) > 0
    );
  }

  // One pass of the warehouse loader, with the raw log written first.
  async function warehouses() {
    bucket ??= await freshBucket(s3);
    await flushRawLog({ db: t.db, s3, bucket, instance: "e2e" });
    await runWarehouses({
      db: t.db,
      versions: new VersionCache(t.db),
      catalogue,
      now: () => new Date(),
      secretKey,
      s3,
      bucket,
    });
  }

  // One pass of audience evaluation.
  async function audiences() {
    await evaluateAudiences({ db: t.db, versions: new VersionCache(t.db), now: () => new Date() });
  }

  return {
    url,
    t,
    privacy,
    warehouses,
    audiences,
    user,
    firstCode: firstCode(auth.options.secret),
    workspace,
    sources,
    batch,
    hook,
    ask,
    work,
    pull,
    replay,
    advance: (ms: number) => void (offset += ms),
    close: async () => {
      // Pages still polling would otherwise reach a dropped database.
      const http = server as import("node:http").Server;
      http.closeAllConnections();
      await new Promise((r) => http.close(r));
      await tail.close();
      await t.drop();
      await rm(pluginDir, { recursive: true, force: true });
    },
  };
}

export type ConsoleApp = Awaited<ReturnType<typeof startConsole>>;
