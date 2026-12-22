import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import variant from "@jitl/quickjs-wasmfile-release-sync";
import { newQuickJSWASMModuleFromVariant, type QuickJSContext, type QuickJSHandle, type QuickJSSyncVariant, type QuickJSWASMModule } from "quickjs-emscripten-core";
import { modulesOf } from "./files.js";
import { PRELUDE } from "./inside.js";

// A plugin's code, run where it can reach nothing but the doors here (D42). It is another
// JavaScript engine, compiled to WebAssembly, so what the code does stays in that engine's memory.

const MEMORY = 64 * 1024 * 1024;
const STACK = 512 * 1024;
const LOAD_MS = 10_000;
// How long it may think at a stretch. It holds up everything else in the process meanwhile.
const THINK_MS = 1_000;
// How long one answer may take, with its requests.
const ANSWER_MS = 120_000;
const MOST_ANSWER = 10 * 1024 * 1024;
const REDIRECTS = 5;
const REFUSED = "refused:";
// Stopped this often within the time, it is left alone until the time is over.
const STRIKES = 3;
const STRIKE_MS = 10 * 60_000;

export type Kind = "destinations" | "sources";
export type Outside = { fetch: typeof fetch; now: () => Date; signal?: AbortSignal; hosts?: readonly string[] };
type Call = Outside & { ok(v: unknown): void; no(e: Error): void };

const HEX: Record<string, true> = { sha1: true, sha256: true, sha384: true, sha512: true, md5: true };

// Dates and bytes as the box writes them.
export const pack = (v: unknown): string =>
  JSON.stringify(v, function (this: Record<string, unknown>, k, x: unknown) {
    const raw = this[k];
    if (raw instanceof Date) return { $date: raw.getTime() };
    if (raw instanceof Uint8Array) return { $bytes: Buffer.from(raw).toString("base64") };
    return x;
  }) ?? "null";
export const open = (s: string): unknown =>
  JSON.parse(s, (_, x: unknown) => {
    if (!x || typeof x !== "object") return x;
    if ("$date" in x) return new Date(x.$date as number);
    if ("$bytes" in x) return Buffer.from(x.$bytes as string, "base64");
    return x;
  });

export const allowedHost = (host: string, hosts: readonly string[]): boolean => hosts.some((h) => (h.startsWith("*.") ? host.endsWith(h.slice(1).toLowerCase()) && host.length > h.length - 1 : host === h.toLowerCase()));

export class Box {
  private vm!: QuickJSContext;
  private deadline = 0;
  private calls = new Map<number, Call>();
  private nth = 0;
  private strikes: number[] = [];
  // Counts restarts, so an answer meant for the engine before is dropped.
  private life = 0;
  // Why it has to start again, when its own code caught the reason.
  private spent: string | undefined;

  private constructor(
    private engine: QuickJSWASMModule,
    private name: string,
    private entry: string,
    private files: ReadonlyMap<string, Buffer>,
    private hosts: readonly string[],
  ) {}

  static async open(name: string, entry: string, files: ReadonlyMap<string, Buffer>, hosts: readonly string[]): Promise<Box> {
    // An engine of its own, so one plugin's trouble is never another's.
    const box = new Box(await newQuickJSWASMModuleFromVariant(variant as unknown as QuickJSSyncVariant), name, entry, files, hosts);
    box.start();
    return box;
  }

  // An answer given at once, such as an event mapped.
  sync(fn: string, ...args: string[]): unknown {
    return this.run(THINK_MS, () => open(this.call(fn, args)));
  }

  // An answer that waits on requests, each held to the hosts it lists.
  async(kind: Kind, module: string, path: string, args: unknown[], out: Outside): Promise<unknown> {
    const id = ++this.nth;
    return new Promise<unknown>((resolve, reject) => {
      const late = setTimeout(() => end(() => reject(new Error(`${this.name} gave no answer in ${ANSWER_MS / 1000} seconds`))), ANSWER_MS);
      const aborted = () => end(() => reject(out.signal?.reason instanceof Error ? out.signal.reason : new Error("stopped")));
      const end = (then: () => void) => {
        clearTimeout(late);
        out.signal?.removeEventListener("abort", aborted);
        // Nothing it left running can ask for more.
        this.calls.delete(id);
        then();
      };
      this.calls.set(id, { ...out, ok: (v) => end(() => resolve(v)), no: (e) => end(() => reject(e)) });
      if (out.signal?.aborted) return aborted();
      out.signal?.addEventListener("abort", aborted, { once: true });
      try {
        this.run(THINK_MS, () => this.call("__async", [id, kind, module, path, pack(args)]));
      } catch (err) {
        this.calls.get(id)?.no(err as Error);
      }
    });
  }

  close(): void {
    this.life++;
    for (const c of [...this.calls.values()]) c.no(new Error(`${this.name} was changed or removed`));
    this.drop();
  }

  private start(): void {
    const life = ++this.life;
    const vm = this.engine.newContext();
    this.vm = vm;
    vm.runtime.setMemoryLimit(MEMORY);
    vm.runtime.setMaxStackSize(STACK);
    vm.runtime.setInterruptHandler(() => Date.now() > this.deadline);
    const { entry, normalize, load } = modulesOf(this.files);
    vm.runtime.setModuleLoader(
      (n) => {
        try {
          if (n.startsWith(REFUSED)) throw new Error(n.slice(REFUSED.length));
          return load(n);
        } catch (err) {
          return { error: err as Error };
        }
      },
      // The engine drops the reason given here, so it goes along as the name.
      (from, spec) => {
        try {
          return normalize(from, spec);
        } catch (err) {
          return REFUSED + (err as Error).message;
        }
      },
    );
    this.doors(life);
    this.deadline = Date.now() + LOAD_MS;
    this.done(vm.evalCode(PRELUDE, "olanva.js"));
    const main = `import * as p from ${JSON.stringify(entry(this.entry))}; import { z } from "zod"; __use(p.olanva ?? p.default?.olanva ?? p.default ?? {}, z.toJSONSchema);`;
    const r = vm.evalCode(main, "plugin:/", { type: "module" });
    if (r.error) this.done(r);
    else {
      this.jobs();
      const state = vm.getPromiseState(r.value);
      r.value.dispose();
      if (state.type === "rejected") this.fail(state.error);
      if (state.type === "pending") throw new Error("it waits for something as it loads, which a sealed plugin can't");
      if (state.type === "fulfilled" && !state.notAPromise) state.value.dispose();
    }
  }

  private doors(life: number): void {
    const vm = this.vm;
    const door = (name: string, fn: (...a: any[]) => string | number | void) =>
      vm
        .newFunction(name, (...hs) => {
          const v = fn(...hs.map((h) => vm.dump(h)));
          return typeof v === "string" ? vm.newString(v) : typeof v === "number" ? vm.newNumber(v) : vm.undefined;
        })
        .consume((h) => vm.setProp(vm.global, name, h));
    door("__text", (b: string) => Buffer.from(b, "base64").toString("utf8"));
    door("__url", (u: string, base: string) => {
      if (!URL.canParse(u, base || undefined)) return "null";
      const { protocol, host, hostname, port, origin, pathname, search, hash, username, password } = new URL(u, base || undefined);
      return JSON.stringify({ protocol, host, hostname, port, origin, pathname, search, hash, username, password });
    });
    door("__random", (n: number, uuid: boolean) => (uuid ? randomUUID() : randomBytes(Math.min(Math.max(n, 0), 65_536)).toString("base64")));
    door("__hash", (alg: string, data: string, key: string, keyed: boolean) => {
      const a = alg.toLowerCase().replace("-", "");
      if (!HEX[a]) throw new Error(`no hash named ${alg}`);
      return (keyed ? createHmac(a, Buffer.from(key, "base64")) : createHash(a)).update(Buffer.from(data, "base64")).digest("base64");
    });
    door("__log", (line: string) => void process.stderr.write(`${this.name}: ${String(line).slice(0, 500)}\n`));
    door("__now", (call: number) => (this.calls.get(call)?.now() ?? new Date()).getTime());
    door("__done", (call: number, text: string) => {
      const c = this.calls.get(call);
      const r = open(text) as { v?: unknown; e?: string };
      if (r.e === "interrupted" || r.e === "out of memory") this.spent = r.e;
      else if (r.e !== undefined) c?.no(new Error(r.e));
      else c?.ok(r.v);
    });
    const settle = (id: number, text: string, bad: boolean) => {
      if (life !== this.life) return;
      try {
        this.run(THINK_MS, () => this.call("__settle", [id, text, bad]));
      } catch {
        // Its own trouble, already told to whoever asked.
      }
    };
    door("__sleep", (id: number, ms: number) => {
      setTimeout(() => settle(id, "", false), Math.min(Math.max(Number(ms) || 0, 0), ANSWER_MS)).unref();
    });
    door("__fetch", (call: number, id: number, url: string, init: string) => {
      this.request(call, url, open(init) as Asked).then(
        (r) => settle(id, JSON.stringify(r), false),
        (err: unknown) => settle(id, err instanceof Error ? err.message : String(err), true),
      );
    });
  }

  // The one way out. Every step of a redirect is held to the same hosts.
  private async request(call: number, url: string, init: Asked): Promise<{ status: number; headers: Record<string, string>; body: string }> {
    const c = this.calls.get(call);
    if (!c) throw new Error("it asked for a page while nothing was asked of it");
    let { method, body, headers } = init;
    for (let hop = 0, at = url; ; hop++) {
      if (!URL.canParse(at)) throw new Error(`${at.slice(0, 200)} is not an address`);
      const u = new URL(at);
      if (u.protocol !== "https:" || u.port !== "") throw new Error(`${u.host} is not reached over plain https`);
      if (!allowedHost(u.hostname, this.hosts) && !allowedHost(u.hostname, c.hosts ?? [])) throw new Error(`${this.name} may not send to ${u.hostname}`);
      const res = await c.fetch(u.href, { method, headers, redirect: "manual", ...(body !== undefined && { body: body as BodyInit }), ...(c.signal && { signal: c.signal }) });
      const next = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
      if (next === null || init.redirect === "manual") return { status: res.status, headers: Object.fromEntries(res.headers), body: await limited(res) };
      if (init.redirect === "error" || hop === REDIRECTS || !URL.canParse(next, u)) throw new Error(`${u.hostname} sent it elsewhere`);
      const to = new URL(next, u);
      // As a browser does: a key for one site never goes along to another.
      if (to.origin !== u.origin) headers = Object.fromEntries(Object.entries(headers).filter(([k]) => !["authorization", "cookie", "proxy-authorization"].includes(k.toLowerCase())));
      if (res.status === 303 || (res.status < 303 && method.toUpperCase() === "POST")) [method, body] = ["GET", undefined];
      at = to.href;
    }
  }

  // Runs it for a while at most. One that never stops is thrown away and started again.
  private run<T>(ms: number, f: () => T): T {
    const now = Date.now();
    this.strikes = this.strikes.filter((t) => now - t < STRIKE_MS);
    if (this.strikes.length >= STRIKES) throw new Error(`${this.name} kept running too long, so it is stopped for a while`);
    this.deadline = now + ms;
    this.spent = undefined;
    try {
      const v = f();
      this.jobs();
      if (this.spent) throw stopped(this.name, this.spent);
      return v;
    } catch (err) {
      if (err instanceof Stopped) {
        this.strikes.push(now);
        for (const c of [...this.calls.values()]) c.no(err);
        this.drop();
        this.start();
      }
      throw err;
    }
  }

  private jobs(): void {
    // A few at a time, as many short steps never meet the interrupt.
    while (this.vm.runtime.hasPendingJob()) {
      if (Date.now() > this.deadline) throw stopped(this.name, "interrupted");
      const r = this.vm.runtime.executePendingJobs(200);
      if (r.error) this.fail(r.error);
      r.dispose();
    }
  }

  private call(fn: string, args: (string | number | boolean)[]): string {
    const vm = this.vm;
    const hs = args.map((a) => (typeof a === "string" ? vm.newString(a) : typeof a === "number" ? vm.newNumber(a) : a ? vm.true : vm.false));
    const f = vm.getProp(vm.global, fn);
    try {
      return String(this.done(vm.callFunction(f, vm.undefined, ...hs)));
    } finally {
      f.dispose();
      for (const h of hs) h.dispose();
    }
  }

  private done(r: ReturnType<QuickJSContext["evalCode"]>): unknown {
    if (r.error) this.fail(r.error);
    const v: unknown = this.vm.dump(r.value);
    r.value.dispose();
    return v;
  }

  private fail(h: QuickJSHandle): never {
    const e: unknown = this.vm.dump(h);
    h.dispose();
    const message = e && typeof e === "object" && "message" in e ? String(e.message) : String(e);
    if (message === "interrupted" || message === "out of memory") throw stopped(this.name, message);
    throw new Error(message);
  }

  private drop(): void {
    try {
      this.vm.dispose();
    } catch {
      // One stopped halfway can hold on to things. Its memory goes with the engine.
    }
  }
}

class Stopped extends Error {}
const stopped = (name: string, why: string) => new Stopped(why === "interrupted" ? `${name} ran too long and was stopped` : `${name} used too much memory and was stopped`);
type Asked = { method: string; headers: Record<string, string>; redirect?: string; body?: string | Buffer };

async function limited(res: Response): Promise<string> {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of res.body ?? []) {
    size += part.length;
    if (size > MOST_ANSWER) throw new Error("the answer is over 10 MB");
    parts.push(part);
  }
  return Buffer.concat(parts).toString("utf8");
}
