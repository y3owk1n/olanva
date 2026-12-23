import { MessageChannel, receiveMessageOnPort, Worker, type MessagePort } from "node:worker_threads";
import { ANSWERED, BUSY, FINISHED, MOST_TEXT, THINK_MS, type Answer, type ToHost, type ToThread } from "./talk.js";

// The host's side of a sealed plugin (D42). It holds the one way out, a request to the hosts an
// admin allowed, and ends the plugin's thread when it won't stop by itself.

const LOAD_MS = 10_000;
// The thread stops itself after a second of thinking. Past this it is ended from here.
const HARD_MS = 2_500;
// How long the host stands still for one answer at most, with others before it.
const WAIT_MS = 5_000;
// How long one answer may take, with its requests.
const ANSWER_MS = 120_000;
// How much of a minute it may work, and how much the host may stand still for its slow answers.
const WORK_MS = 30_000;
const HELD_MS = 3_000;
const SLOW_MS = 20;
const REDIRECTS = 5;
const AT_ONCE = 20;
const MOST_WAITING = 2_000;
// Text that waiting requests may hold here, in all.
const MOST_HELD = 40 * 1024 * 1024;
// Stopped this often within the time, it is left alone until the time is over.
const STRIKES = 3;
const STRIKE_MS = 10 * 60_000;

export type Kind = "destinations" | "sources";
export type Outside = {
  fetch: typeof fetch;
  now: () => Date;
  signal?: AbortSignal;
  hosts?: readonly string[];
  stream?: AbortController;
};
type Call = Outside & { over: AbortController; ok(v: unknown): void; no(e: Error): void };
type Asked = { method: string; headers: Record<string, string>; redirect?: string; body?: string | Buffer };

// Dates and bytes, which JSON has no word for, as the box writes them (inside.ts).
const DATE = "$olanva:date";
const BYTES = "$olanva:bytes";
export const pack = (v: unknown): string =>
  JSON.stringify(v, function (this: Record<string, unknown>, k, x: unknown) {
    const raw = this[k];
    if (raw instanceof Date) return { [DATE]: raw.getTime() };
    if (raw instanceof Uint8Array) return { [BYTES]: Buffer.from(raw).toString("base64") };
    return x;
  }) ?? "null";
// Read as plain data. A key that would reach an object's prototype is dropped, and so is the one
// character Postgres can't keep.
export const open = (s: string): unknown =>
  JSON.parse(s, function (this: unknown, k, x: unknown) {
    if (k === "__proto__") return undefined;
    if (typeof x === "string") return x.includes("\0") ? x.replaceAll("\0", "") : x;
    if (!x || typeof x !== "object") return x;
    const o = x as Record<string, unknown>;
    if (typeof o[DATE] === "number") return new Date(o[DATE]);
    if (typeof o[BYTES] === "string") return Buffer.from(o[BYTES], "base64");
    if (!Array.isArray(x)) for (const key of Object.keys(o)) if (key.includes("\0")) delete o[key];
    return x;
  });

export const allowedHost = (host: string, hosts: readonly string[]): boolean =>
  hosts.some((h) =>
    h.startsWith("*.")
      ? host.endsWith(h.slice(1).toLowerCase()) && host.length > h.length - 1
      : host === h.toLowerCase(),
  );

export class Box {
  private worker: Worker | undefined;
  private port!: MessagePort;
  private answers!: MessagePort;
  private state!: Int32Array;
  private up = false;
  private starting: Promise<void> | undefined;
  private closed = false;
  private seq = 0;
  private calls = new Map<number, Call>();
  private nth = 0;
  private timers = new Set<NodeJS.Timeout>();
  private active = 0;
  private waiting: (() => void)[] = [];
  private heldText = 0;
  // Pulls between two pages, whose requests go on.
  private streams = 0;
  private strikes: number[] = [];
  private watching: NodeJS.Timeout | undefined;
  private minute = { from: 0, busy: 0, held: 0 };

  private constructor(
    private name: string,
    private entry: string,
    private files: ReadonlyMap<string, Buffer>,
    private hosts: readonly string[],
    private onStopped: (reason: string) => void,
  ) {}

  static async open(
    name: string,
    entry: string,
    files: ReadonlyMap<string, Buffer>,
    hosts: readonly string[],
    onStopped: (reason: string) => void = () => {},
  ): Promise<Box> {
    const box = new Box(name, entry, files, hosts, onStopped);
    await box.start();
    return box;
  }

  // An answer given at once, such as an event mapped. The host stands still for it.
  sync(fn: string, ...args: string[]): unknown {
    this.ready();
    const n = this.post({ fn, args, wait: true });
    const from = Date.now();
    for (let last = Atomics.load(this.state, ANSWERED); last !== n; last = Atomics.load(this.state, ANSWERED)) {
      const before = Atomics.load(this.state, FINISHED);
      const r = Atomics.wait(this.state, ANSWERED, last, HARD_MS);
      if (r === "timed-out" && (Atomics.load(this.state, FINISHED) === before || Date.now() - from > WAIT_MS))
        throw this.stop("ran too long and was stopped");
    }
    const took = Date.now() - from;
    if (took > SLOW_MS) this.minute.held += took;
    let got: Answer | undefined;
    for (let m = receiveMessageOnPort(this.answers); m; m = receiveMessageOnPort(this.answers))
      if ((m.message as Answer).n === n) got = m.message as Answer;
    if (!got) throw new Error(`${this.name} gave no answer`);
    if ("error" in got) throw got.spent ? this.stop(why(got.error)) : new Error(got.error);
    return open(got.text);
  }

  // An answer that waits on requests, each held to the hosts it lists.
  async async(kind: Kind, module: string, path: string, args: unknown[], out: Outside): Promise<unknown> {
    // One being started afresh is worth the moment.
    await this.starting;
    const id = ++this.nth;
    return new Promise<unknown>((resolve, reject) => {
      const over = out.stream ?? new AbortController();
      const late = setTimeout(
        () => end(() => reject(new Error(`${this.name} gave no answer in ${ANSWER_MS / 1000} seconds`))),
        ANSWER_MS,
      );
      const aborted = () =>
        end(() => reject(out.signal?.reason instanceof Error ? out.signal.reason : new Error("stopped")));
      const end = (then: () => void) => {
        clearTimeout(late);
        out.signal?.removeEventListener("abort", aborted);
        this.calls.delete(id);
        if (!out.stream) over.abort();
        this.quiet();
        then();
      };
      try {
        this.ready();
      } catch (err) {
        clearTimeout(late);
        return reject(err as Error);
      }
      this.calls.set(id, { ...out, over, ok: (v) => end(() => resolve(v)), no: (e) => end(() => reject(e)) });
      if (out.signal?.aborted) return aborted();
      out.signal?.addEventListener("abort", aborted, { once: true });
      this.post({ fn: "__async", args: [id, kind, module, path, pack(args)], wait: false, call: id });
    });
  }

  // A pull is one piece of work over many answers, so what it waits for goes on in between.
  stream(): { signal: AbortController; end(): void } {
    const signal = new AbortController();
    this.streams++;
    return { signal, end: () => (this.streams--, signal.abort(), this.quiet()) };
  }

  close(): void {
    this.closed = true;
    this.end(new Error(`${this.name} was changed or removed`));
  }

  private async start(): Promise<void> {
    const main = new MessageChannel();
    const side = new MessageChannel();
    const shared = new SharedArrayBuffer(12);
    // Nothing of this process goes along: no environment, no arguments.
    const worker = new Worker(new URL("./thread.js", import.meta.url), {
      workerData: { port: main.port2, answers: side.port2, shared, entry: this.entry, files: this.files },
      transferList: [main.port2, side.port2],
      env: {},
      argv: [],
      execArgv: [],
      resourceLimits: { maxOldGenerationSizeMb: 192 },
    });
    this.worker = worker;
    [this.port, this.answers, this.state, this.seq] = [main.port1, side.port1, new Int32Array(shared), 0];
    this.minute = { from: Date.now(), busy: 0, held: 0 };
    await new Promise<void>((resolve, reject) => {
      const no = (reason: string) => {
        clearTimeout(late);
        void worker.terminate();
        main.port1.close();
        side.port1.close();
        if (this.worker === worker) this.worker = undefined;
        reject(new Error(reason));
      };
      const late = setTimeout(() => no("it takes too long to start"), LOAD_MS);
      main.port1.on("message", (m: ToHost) => {
        if (this.worker !== worker) return;
        if (m.say === "ready") {
          clearTimeout(late);
          this.up = true;
          return resolve();
        }
        if (m.say === "broken") return no(m.error);
        this.hear(m);
      });
      // A thread that dies by itself, such as for want of memory.
      const died = (err?: Error) => {
        if (this.worker !== worker) return;
        if (this.up) this.stop("failed and was stopped");
        else no(err?.message ?? "it ended as it started");
      };
      worker.on("error", died);
      worker.on("exit", () => died());
    });
    // Waiting for its next question is no reason for the process to stay.
    worker.unref();
    main.port1.unref();
    if (this.closed) this.end(new Error(`${this.name} was changed or removed`));
  }

  private hear(m: ToHost): void {
    if (m.say === "log")
      return void process.stderr.write(`${this.name}: ${m.line.replace(/[\x00-\x1f\x7f]+/g, " ")}\n`);
    if (m.say === "failed") {
      if (m.spent) return void this.stop(why(m.error));
      return m.call === undefined ? undefined : this.calls.get(m.call)?.no(new Error(m.error));
    }
    if (m.say === "done") {
      const c = this.calls.get(m.call);
      if (!c) return;
      try {
        const r = open(m.text) as { v?: unknown; e?: unknown };
        return r.e !== undefined ? c.no(new Error(String(r.e).slice(0, 2_000))) : c.ok(r.v);
      } catch {
        return c.no(new Error(`${this.name} gave an answer that can't be read`));
      }
    }
    if (m.say === "sleep") {
      // Time passes only while something is asked of it.
      if (!(this.calls.size || this.streams) || this.timers.size >= MOST_WAITING) return;
      const t = setTimeout(
        () => (this.timers.delete(t), this.settle(m.id, "", false)),
        Math.min(Math.max(m.ms, 1), ANSWER_MS),
      );
      this.timers.add(t);
      return;
    }
    if (m.say === "fetch") {
      this.request(m.call, m.url, m.init).then(
        (r) => this.settle(m.id, JSON.stringify(r), false),
        (err: unknown) => this.settle(m.id, err instanceof Error ? err.message : String(err), true),
      );
    }
  }

  private settle(id: number, text: string, bad: boolean): void {
    if (!this.up || !(this.calls.size || this.streams)) return;
    if (this.overworked()) return void this.stop("worked too much of a minute and was stopped");
    this.post({ fn: "__settle", args: [id, text, bad], wait: false });
  }

  // Nothing is asked of it, so nothing it left waiting goes on.
  private quiet(): void {
    if (this.calls.size || this.streams) return;
    const left = this.timers.size + this.active + this.waiting.length;
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    if (left && this.up) this.post({ fn: "__forget", args: [], wait: false });
  }

  // The one way out. Every step of a redirect is held to the same hosts.
  private async request(
    call: number,
    url: string,
    asked: string,
  ): Promise<{ status: number; headers: Record<string, string>; body: string }> {
    const c = this.calls.get(call);
    if (!c) throw new Error("it asked for a page while nothing was asked of it");
    if (this.active >= AT_ONCE) {
      if (this.waiting.length >= MOST_WAITING || this.heldText + asked.length > MOST_HELD)
        throw new Error("it asks for too much at once");
      this.heldText += asked.length;
      await new Promise<void>((go) => this.waiting.push(go));
      this.heldText -= asked.length;
    }
    this.active++;
    try {
      if (c.over.signal.aborted) throw new Error("no longer asked for");
      const init = open(asked) as Asked;
      let { method, body, headers } = init;
      if (
        typeof method !== "string" ||
        !headers ||
        typeof headers !== "object" ||
        (body !== undefined && typeof body !== "string" && !Buffer.isBuffer(body))
      )
        throw new Error("not a request");
      const signal = c.signal ? AbortSignal.any([c.signal, c.over.signal]) : c.over.signal;
      for (let hop = 0, at = url; ; hop++) {
        if (!URL.canParse(at)) throw new Error(`${at.slice(0, 200)} is not an address`);
        const u = new URL(at);
        if (u.protocol !== "https:" || u.port !== "") throw new Error(`${u.host} is not reached over plain https`);
        if (!allowedHost(u.hostname, this.hosts) && !allowedHost(u.hostname, c.hosts ?? []))
          throw new Error(`${this.name} may not send to ${u.hostname}`);
        const res = await c.fetch(u.href, {
          method,
          headers,
          redirect: "manual",
          signal,
          ...(body !== undefined && { body: body as BodyInit }),
        });
        const next = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
        if (next === null || init.redirect === "manual")
          return { status: res.status, headers: Object.fromEntries(res.headers), body: await limited(res) };
        if (init.redirect === "error" || hop === REDIRECTS || !URL.canParse(next, u))
          throw new Error(`${u.hostname} sent it elsewhere`);
        const to = new URL(next, u);
        // As a browser does: a key for one site never goes along to another.
        if (to.origin !== u.origin)
          headers = Object.fromEntries(
            Object.entries(headers).filter(
              ([k]) => !["authorization", "cookie", "proxy-authorization"].includes(k.toLowerCase()),
            ),
          );
        if (res.status === 303 || (res.status < 303 && method.toUpperCase() === "POST"))
          [method, body] = ["GET", undefined];
        at = to.href;
      }
    } finally {
      this.active--;
      this.waiting.shift()?.();
    }
  }

  private ready(): void {
    if (this.closed) throw new Error(`${this.name} was changed or removed`);
    if (!this.up)
      throw new Error(
        this.recent().length >= STRIKES
          ? `${this.name} kept running too long, so it is stopped for a while`
          : `${this.name} is starting again`,
      );
    if (this.overworked()) throw this.stop("worked too much of a minute and was stopped");
  }

  private overworked(): boolean {
    const busy = Atomics.load(this.state, BUSY);
    if (Date.now() - this.minute.from > 60_000) this.minute = { from: Date.now(), busy, held: 0 };
    return busy - this.minute.busy > WORK_MS || this.minute.held > HELD_MS;
  }

  private post(m: Omit<ToThread, "n">): number {
    const n = ++this.seq;
    this.port.postMessage({ ...m, n } satisfies ToThread);
    if (!m.wait) this.watch();
    return n;
  }

  // Ended when a message has been with it for too long. Its own clock can't see inside every step.
  private watch(): void {
    if (this.watching) return;
    const before = Atomics.load(this.state, FINISHED);
    this.watching = setTimeout(() => {
      this.watching = undefined;
      if (!this.up) return;
      const now = Atomics.load(this.state, FINISHED);
      if (now === this.seq) return;
      if (now === before) this.stop("ran too long and was stopped");
      else this.watch();
    }, HARD_MS);
    this.watching.unref();
  }

  private recent = () => (this.strikes = this.strikes.filter((t) => Date.now() - t < STRIKE_MS));

  // Ended and started afresh, without what it held. Often enough, it stays down for a while.
  private stop(reason: string): Error {
    const err = new Error(`${this.name} ${reason}`);
    if (!this.up) return err;
    this.end(err);
    this.struck(err.message);
    return err;
  }

  // One that won't start again counts the same, and is tried once more when the time is over.
  private struck(reason: string): void {
    this.strikes.push(Date.now());
    this.onStopped(reason);
    const again = () => {
      if (this.closed) return;
      const mine: Promise<void> = this.start()
        .catch((e: unknown) => {
          if (!this.closed)
            this.struck(`${this.name} didn't start again, as ${e instanceof Error ? e.message : String(e)}`);
        })
        .then(() => {
          if (this.starting === mine) this.starting = undefined;
        });
      this.starting = mine;
    };
    if (this.recent().length < STRIKES) again();
    else setTimeout(again, STRIKE_MS).unref();
  }

  private end(err: Error): void {
    this.up = false;
    const worker = this.worker;
    this.worker = undefined;
    clearTimeout(this.watching);
    this.watching = undefined;
    if (worker) {
      void worker.terminate();
      this.port.close();
      this.answers.close();
    }
    for (const c of this.calls.values()) c.no(err);
    for (const go of this.waiting.splice(0)) go();
  }
}

const why = (error: string) =>
  error === "out of memory" ? "used too much memory and was stopped" : "ran too long and was stopped";

async function limited(res: Response): Promise<string> {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of res.body ?? []) {
    size += part.length;
    if (size > MOST_TEXT) throw new Error("the answer is over 10 MB");
    parts.push(part);
  }
  return Buffer.concat(parts).toString("utf8");
}
export { THINK_MS };
