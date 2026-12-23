import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { workerData, type MessagePort } from "node:worker_threads";
import variant from "@jitl/quickjs-wasmfile-release-sync";
import {
  newQuickJSWASMModuleFromVariant,
  newVariant,
  type QuickJSContext,
  type QuickJSHandle,
  type QuickJSSyncVariant,
} from "quickjs-emscripten-core";
import { modulesOf } from "./files.js";
import { PRELUDE } from "./inside.js";
import {
  ANSWERED,
  AT_ONCE_MS,
  BUSY,
  FINISHED,
  MOST_TEXT,
  THINK_MS,
  type Start,
  type ToHost,
  type ToThread,
} from "./talk.js";

// Where a plugin's code runs (D42): another JavaScript engine, compiled to WebAssembly, on a thread
// of its own that the host can end whatever the code does. Requests and waiting are the host's.

const PAGES = 1536; // 96 MB, all the engine can ever have.
const MEMORY = 64 * 1024 * 1024;
const STACK = 512 * 1024;
const LOAD_MS = 8_000;
const REFUSED = "refused:";
const MOST_LINES = 20;
const HASHES = new Set(["sha1", "sha256", "sha384", "sha512", "md5"]);

const { port, answers, shared, entry, files } = workerData as Start & { port: MessagePort; answers: MessagePort };
const state = new Int32Array(shared);
const say = (m: ToHost) => port.postMessage(m);

class Spent extends Error {}
let deadline = 0;
let vm: QuickJSContext;

function fail(h: QuickJSHandle): never {
  const e: unknown = vm.dump(h);
  h.dispose();
  const message = (e && typeof e === "object" && "message" in e ? String(e.message) : String(e)).slice(0, 2_000);
  throw message === "interrupted" || message === "out of memory" ? new Spent(message) : new Error(message);
}
function done(r: ReturnType<QuickJSContext["evalCode"]>): unknown {
  if (r.error) fail(r.error);
  const v: unknown = vm.dump(r.value);
  r.value.dispose();
  return v;
}
function jobs(): void {
  // A few at a time, as many short steps never meet the interrupt.
  while (vm.runtime.hasPendingJob()) {
    if (Date.now() > deadline) throw new Spent("interrupted");
    const r = vm.runtime.executePendingJobs(200);
    if (r.error) fail(r.error);
    r.dispose();
  }
}
let spent: string | undefined;
function call(fn: string, args: (string | number | boolean)[], ms: number): string {
  deadline = Date.now() + ms;
  spent = undefined;
  const hs = args.map((a) =>
    typeof a === "string" ? vm.newString(a) : typeof a === "number" ? vm.newNumber(a) : a ? vm.true : vm.false,
  );
  const f = vm.getProp(vm.global, fn);
  let out: unknown;
  try {
    out = done(vm.callFunction(f, vm.undefined, ...hs));
    jobs();
  } finally {
    f.dispose();
    for (const h of hs) h.dispose();
  }
  if (spent) throw new Spent(spent);
  const text = String(out);
  if (text.length > MOST_TEXT) throw new Error("its answer is over 10 MB");
  return text;
}

function doors(): void {
  const door = (name: string, fn: (...a: any[]) => string | number | void) =>
    vm
      .newFunction(name, (...hs) => {
        const v = fn(
          ...hs.map((h) => (["string", "number", "boolean"].includes(vm.typeof(h)) ? vm.dump(h) : undefined)),
        );
        return typeof v === "string" ? vm.newString(v) : typeof v === "number" ? vm.newNumber(v) : vm.undefined;
      })
      .consume((h) => vm.setProp(vm.global, name, h));
  door("__text", (b: string) => Buffer.from(String(b), "base64").toString("utf8"));
  door("__url", (u: string, base: string) => {
    if (!URL.canParse(u, base || undefined)) return "null";
    const {
      protocol,
      host,
      hostname,
      port: p,
      origin,
      pathname,
      search,
      hash,
      username,
      password,
    } = new URL(u, base || undefined);
    return JSON.stringify({ protocol, host, hostname, port: p, origin, pathname, search, hash, username, password });
  });
  door("__random", (n: number, uuid: boolean) =>
    uuid ? randomUUID() : randomBytes(Math.min(Math.max(Math.trunc(Number(n)) || 0, 0), 65_536)).toString("base64"),
  );
  door("__hash", (alg: string, data: string, key: string, keyed: boolean) => {
    const a = String(alg).toLowerCase().replace("-", "");
    if (!HASHES.has(a)) throw new Error(`no hash named ${a}`);
    return (keyed ? createHmac(a, Buffer.from(String(key), "base64")) : createHash(a))
      .update(Buffer.from(String(data), "base64"))
      .digest("base64");
  });
  let minute = 0;
  let lines = 0;
  door("__log", (line: string) => {
    const now = Math.floor(Date.now() / 60_000);
    if (now !== minute) [minute, lines] = [now, 0];
    if (lines++ < MOST_LINES) say({ say: "log", line: String(line).slice(0, 500) });
  });
  door("__now", () => Date.now());
  door("__done", (id: number, text: string) => {
    const t = String(text);
    // Its own code caught why it has to stop.
    const why = /^\{"e":"(interrupted|out of memory)"\}$/.exec(t.slice(0, 40))?.[1];
    if (why) spent = why;
    else say({ say: "done", call: Number(id), text: t.length > MOST_TEXT ? '{"e":"its answer is over 10 MB"}' : t });
  });
  door("__sleep", (id: number, ms: number) => say({ say: "sleep", id: Number(id), ms: Number(ms) || 0 }));
  door("__fetch", (id: number, wait: number, url: string, init: string) => {
    if (String(init).length > MOST_TEXT || String(url).length > 10_000) throw new Error("the request is over 10 MB");
    say({ say: "fetch", call: Number(id), id: Number(wait), url: String(url), init: String(init) });
  });
}

async function start(): Promise<void> {
  const wasmMemory = new WebAssembly.Memory({ initial: 256, maximum: PAGES });
  const engine = await newQuickJSWASMModuleFromVariant(
    newVariant(variant as unknown as QuickJSSyncVariant, { wasmMemory }),
  );
  vm = engine.newContext();
  vm.runtime.setMemoryLimit(MEMORY);
  vm.runtime.setMaxStackSize(STACK);
  vm.runtime.setInterruptHandler(() => Date.now() > deadline);
  const { entry: named, normalize, load } = modulesOf(new Map([...files].map(([k, v]) => [k, Buffer.from(v)])));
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
  doors();
  deadline = Date.now() + LOAD_MS;
  done(vm.evalCode(PRELUDE, "olanva.js"));
  const r = vm.evalCode(
    `import * as p from ${JSON.stringify(named(entry))}; import { z } from "zod"; __use(p.olanva ?? p.default?.olanva ?? p.default ?? {}, z.toJSONSchema);`,
    "plugin:/",
    { type: "module" },
  );
  if (r.error) fail(r.error);
  jobs();
  const s = vm.getPromiseState(r.value);
  r.value.dispose();
  if (s.type === "rejected") fail(s.error);
  if (s.type === "pending") throw new Error("it waits for something as it loads, which a sealed plugin can't");
  if (!s.notAPromise) s.value.dispose();
}

port.on("message", (m: ToThread) => {
  const from = performance.now();
  let out: { text: string } | { error: string; spent: boolean };
  try {
    out = { text: call(m.fn, m.args, m.wait ? AT_ONCE_MS : THINK_MS) };
  } catch (err) {
    out = { error: err instanceof Error ? err.message : String(err), spent: err instanceof Spent };
  }
  Atomics.add(state, BUSY, Math.ceil(performance.now() - from));
  if (m.wait) {
    answers.postMessage({ n: m.n, ...out });
    Atomics.store(state, ANSWERED, m.n);
    Atomics.notify(state, ANSWERED);
  } else if ("error" in out)
    say({ say: "failed", ...(m.call !== undefined && { call: m.call }), error: out.error, spent: out.spent });
  Atomics.store(state, FINISHED, m.n);
});

start().then(
  () => say({ say: "ready" }),
  (err: unknown) =>
    say({
      say: "broken",
      error:
        err instanceof Spent
          ? err.message === "interrupted"
            ? "it takes too long to start"
            : "it uses too much memory to start"
          : err instanceof Error
            ? err.message
            : String(err),
    }),
);
