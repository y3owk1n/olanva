// What a sealed plugin finds around it (D42). This text runs inside the box, before the plugin and
// around each call to it. There is no file, no process and no network in there. What it can reach is
// what is put here, and each __ function is a door the host holds.

// Dates and bytes, which JSON has no word for. The host has the same two.
export const CODEC = `
const pack = (v) => JSON.stringify(v, function (k, x) {
  const raw = this[k];
  if (raw instanceof Date) return { "$olanva:date": raw.getTime() };
  if (raw instanceof Uint8Array) return { "$olanva:bytes": toBase64(raw) };
  return x;
}) ?? "null";
const open = (s) => JSON.parse(s, (_, x) => (x && typeof x === "object" ? ("$olanva:date" in x ? new Date(x["$olanva:date"]) : "$olanva:bytes" in x ? Buffer.from(x["$olanva:bytes"], "base64") : x) : x));
`;

export const PRELUDE = `
"use strict";
(() => {
const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const toBase64 = (b) => {
  let out = "";
  for (let i = 0; i < b.length; i += 3) {
    const n = (b[i] << 16) | ((b[i + 1] ?? 0) << 8) | (b[i + 2] ?? 0);
    out += B64[n >> 18] + B64[(n >> 12) & 63] + (i + 1 < b.length ? B64[(n >> 6) & 63] : "=") + (i + 2 < b.length ? B64[n & 63] : "=");
  }
  return out;
};
const fromBase64 = (s) => {
  const t = String(s).replace(/[=\\s]+/g, "").replace(/-/g, "+").replace(/_/g, "/");
  const out = new Uint8Array(Math.floor((t.length * 3) / 4));
  let n = 0, bits = 0, at = 0;
  for (const c of t) {
    const v = B64.indexOf(c);
    if (v < 0) throw new Error("not base64");
    n = ((n << 6) | v) & 0xffffff;
    bits += 6;
    if (bits >= 8) { bits -= 8; out[at++] = (n >> bits) & 255; }
  }
  return out;
};
class TextEncoder {
  encode(s = "") {
    const out = [];
    for (const c of String(s)) {
      let p = c.codePointAt(0);
      if (p >= 0xd800 && p <= 0xdfff) p = 0xfffd;
      if (p < 128) out.push(p);
      else if (p < 2048) out.push(192 | (p >> 6), 128 | (p & 63));
      else if (p < 65536) out.push(224 | (p >> 12), 128 | ((p >> 6) & 63), 128 | (p & 63));
      else out.push(240 | (p >> 18), 128 | ((p >> 12) & 63), 128 | ((p >> 6) & 63), 128 | (p & 63));
    }
    return new Uint8Array(out);
  }
}
class TextDecoder {
  decode(b = new Uint8Array()) {
    const u = b instanceof Uint8Array ? b : new Uint8Array(b.buffer ?? b);
    return __text(toBase64(u));
  }
}
const fromHex = (s) => Uint8Array.from(s.match(/../g) ?? [], (x) => parseInt(x, 16));
// The little of Node's Buffer that signatures use.
class Buffer extends Uint8Array {
  static from(v, e) {
    const b = typeof v !== "string" ? (v instanceof ArrayBuffer ? new Uint8Array(v) : v) : e === "base64" || e === "base64url" ? fromBase64(v) : e === "hex" ? fromHex(v) : new TextEncoder().encode(v);
    const out = new Buffer(b.length);
    out.set(b);
    return out;
  }
  static concat(list) { const out = new Buffer(list.reduce((n, b) => n + b.length, 0)); let at = 0; for (const b of list) { out.set(b, at); at += b.length; } return out; }
  static isBuffer(b) { return b instanceof Buffer; }
  static byteLength(v, e) { return Buffer.from(v, e).length; }
  toString(e) { return !e || e === "utf8" || e === "utf-8" ? new TextDecoder().decode(this) : as(toBase64(this), e); }
  equals(b) { return toBase64(this) === toBase64(b); }
}
const bytesOf = (d) => (typeof d === "string" ? new TextEncoder().encode(d) : d instanceof Uint8Array ? d : new Uint8Array(d));
globalThis.atob = (s) => Array.from(fromBase64(s), (x) => String.fromCharCode(x)).join("");
globalThis.btoa = (s) => toBase64(Uint8Array.from(String(s), (c) => c.charCodeAt(0)));

class Headers {
  #m = new Map();
  constructor(init) {
    const list = init instanceof Headers ? [...init] : Array.isArray(init) ? init : Object.entries(init ?? {});
    for (const [k, v] of list) if (v !== undefined) this.append(k, v);
  }
  append(k, v) { k = String(k).toLowerCase(); this.#m.set(k, this.#m.has(k) ? this.#m.get(k) + ", " + v : String(v)); }
  set(k, v) { this.#m.set(String(k).toLowerCase(), String(v)); }
  get(k) { return this.#m.get(String(k).toLowerCase()) ?? null; }
  has(k) { return this.#m.has(String(k).toLowerCase()); }
  delete(k) { this.#m.delete(String(k).toLowerCase()); }
  entries() { return this.#m.entries(); }
  [Symbol.iterator]() { return this.#m.entries(); }
  forEach(f) { this.#m.forEach((v, k) => f(v, k, this)); }
}
const form = (s) => encodeURIComponent(s).replace(/%20/g, "+").replace(/[!'()~]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
const unform = (s) => { try { return decodeURIComponent(s.replace(/\\+/g, " ")); } catch { return s; } };
class URLSearchParams {
  #l = [];
  constructor(init = "") {
    if (typeof init === "string") { for (const p of init.replace(/^\\?/, "").split("&")) if (p) { const i = p.indexOf("="); this.#l.push(i < 0 ? [unform(p), ""] : [unform(p.slice(0, i)), unform(p.slice(i + 1))]); } }
    else for (const [k, v] of typeof init[Symbol.iterator] === "function" ? init : Object.entries(init)) this.#l.push([String(k), String(v)]);
  }
  append(k, v) { this.#l.push([String(k), String(v)]); }
  set(k, v) { const i = this.#l.findIndex(([x]) => x === k); this.#l = this.#l.filter(([x], j) => x !== k || j === i); if (i < 0) this.append(k, v); else this.#l[this.#l.findIndex(([x]) => x === k)][1] = String(v); }
  get(k) { return this.#l.find(([x]) => x === k)?.[1] ?? null; }
  getAll(k) { return this.#l.filter(([x]) => x === k).map(([, v]) => v); }
  has(k) { return this.#l.some(([x]) => x === k); }
  delete(k) { this.#l = this.#l.filter(([x]) => x !== k); }
  entries() { return this.#l[Symbol.iterator](); }
  [Symbol.iterator]() { return this.#l[Symbol.iterator](); }
  toString() { return this.#l.map(([k, v]) => form(k) + "=" + form(v)).join("&"); }
}
class URL {
  constructor(url, base) {
    const p = JSON.parse(__url(String(url), base === undefined ? "" : String(base)));
    if (!p) throw new TypeError("Invalid URL");
    Object.assign(this, p);
    this.searchParams = new URLSearchParams(p.search);
  }
  get href() { const q = this.searchParams.toString(); return this.origin + this.pathname + (q ? "?" + q : "") + this.hash; }
  toString() { return this.href; }
  toJSON() { return this.href; }
  static canParse(u, b) { return __url(String(u), b === undefined ? "" : String(b)) !== "null"; }
  static parse(u, b) { return URL.canParse(u, b) ? new URL(u, b) : null; }
}
Object.assign(globalThis, { Buffer, TextEncoder, TextDecoder, Headers, URLSearchParams, URL });
globalThis.crypto = { randomUUID: () => __random(16, true), getRandomValues: (a) => { a.set(fromBase64(__random(a.byteLength, false))); return a; } };
const say = (...a) => __log(a.map((x) => (typeof x === "string" ? x : x instanceof Error ? x.message : JSON.stringify(x))).join(" "));
globalThis.console = { log: say, info: say, warn: say, error: say, debug() {} };

// node:crypto's few that a tool's signatures need.
const digest = (b64) => ({ toString: (e) => as(b64, e) });
const as = (b64, e) => (e === "base64" ? b64 : e === "base64url" ? b64.replace(/\\+/g, "-").replace(/\\//g, "_").replace(/=+$/, "") : e === "hex" ? Array.from(fromBase64(b64), (x) => x.toString(16).padStart(2, "0")).join("") : Buffer.from(fromBase64(b64)));
const hasher = (alg, key) => {
  const parts = [];
  const h = { update: (d) => (parts.push(bytesOf(d)), h), digest: (e) => {
    const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) { all.set(p, at); at += p.length; }
    return as(__hash(String(alg), toBase64(all), key === undefined ? "" : toBase64(bytesOf(key)), key !== undefined), e);
  } };
  return h;
};
globalThis.__crypto = {
  createHash: (alg) => hasher(alg),
  createHmac: (alg, key) => hasher(alg, key),
  randomUUID: crypto.randomUUID,
  randomBytes: (n) => Buffer.from(__random(n, false), "base64"),
  timingSafeEqual: (a, b) => { if (a.length !== b.length) throw new RangeError("Input buffers must have the same byte length"); let d = 0; for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i]; return d === 0; },
};
${CODEC}

// Waiting on the host: a request, or time.
const waits = new Map();
let nth = 0;
const wait = (go) => new Promise((ok, no) => { const id = ++nth; waits.set(id, [ok, no]); go(id); });
// Nothing is asked of it any more, so nothing it waits for will come.
globalThis.__forget = () => waits.clear();
globalThis.__settle = (id, text, bad) => { const w = waits.get(id); waits.delete(id); if (w) bad ? w[1](new Error(text)) : w[0](text); };

class Response {
  #body;
  constructor(r) { this.status = r.status; this.ok = r.status >= 200 && r.status < 300; this.statusText = ""; this.headers = new Headers(r.headers); this.#body = r.body; }
  async text() { return this.#body; }
  async json() { return JSON.parse(this.#body); }
  async arrayBuffer() { return new TextEncoder().encode(this.#body).buffer; }
}
const fetcher = (call) => async (input, init = {}) => {
  let { body } = init;
  const headers = new Headers(init.headers);
  if (body instanceof URLSearchParams) { body = body.toString(); if (!headers.has("content-type")) headers.set("content-type", "application/x-www-form-urlencoded;charset=UTF-8"); }
  else if (body instanceof ArrayBuffer) body = new Uint8Array(body);
  else if (body !== undefined && body !== null && typeof body !== "string" && !(body instanceof Uint8Array)) throw new TypeError("a sealed plugin sends text, form fields or bytes");
  const text = await wait((id) => __fetch(call, id, String(input?.url ?? input), pack({ method: init.method ?? "GET", headers: Object.fromEntries(headers), redirect: init.redirect, ...(body !== undefined && body !== null && { body }) })));
  return new Response(JSON.parse(text));
};
const context = (call, { at, ...c }) => { const from = Date.now(); return { ...c, fetch: fetcher(call), now: () => new Date(at + Date.now() - from) }; };
// A timer counts only while something is asked of the plugin.
globalThis.setTimeout = (f, ms = 0, ...a) => { const id = ++nth; waits.set(id, [() => f(...a), () => {}]); __sleep(id, ms); return id; };
globalThis.clearTimeout = (id) => void waits.delete(id);

let modules;
let schemaOf;
globalThis.__use = (m, toJSONSchema) => { modules = m; schemaOf = toJSONSchema; };
const find = (kind, name) => modules[kind].find((m) => m.name === name);
const at = (o, path) => path.split(".").reduce((x, k) => x?.[k], o);
const plain = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => typeof v !== "function" && v !== undefined));

// What the host needs to stand in for each module: its plain parts, and which functions it has.
globalThis.__describe = () => {
  const fields = (m) => {
    const shape = m.settings?.shape;
    if (!shape) throw new Error(m.name + " has settings that are not a z.object");
    return Object.fromEntries(Object.entries(shape).map(([k, s]) => {
      const without = s.safeParse(undefined);
      return [k, { json: schemaOf(s, { io: "input", unrepresentable: "any" }), optional: without.success, fallback: without.success && without.data !== undefined }];
    }));
  };
  const refined = (m) => !!m.settings._zod?.def?.checks?.length;
  const parts = (o, deep) => (o ? { plain: plain(Object.fromEntries(Object.entries(o).filter(([k]) => !deep.includes(k)))), has: Object.keys(o).filter((k) => typeof o[k] === "function") } : undefined);
  return pack({
    destinations: (modules.destinations ?? []).map((m) => {
      const { settings: _, errors, server, audience, app, warehouse, ...rest } = m;
      return {
        ...parts(rest, []),
        fields: fields(m),
        refined: refined(m),
        errors: (errors ?? []).map(({ match: _, ...e }) => e),
        server: parts(server, []),
        audience: parts(audience, []),
        app: parts(app, []),
        warehouse: !!warehouse,
      };
    }),
    sources: (modules.sources ?? []).map(({ settings: _, ...m }) => ({ ...parts(m, []), fields: fields(find("sources", m.name)), refined: refined(find("sources", m.name)) })),
  });
};

// Whether a vendor's message is one it knows. Its pattern runs in here, as it can be made never to end.
globalThis.__error = (name, i, text) => String(find("destinations", name).errors[i].match.test(text));

const settingsOf = (kind, name) => find(kind, name).settings;
const issues = (r) => (r.success ? { ok: true, data: r.data } : { ok: false, issues: r.error.issues.map((i) => ({ path: i.path, message: i.message })) });
globalThis.__field = (kind, name, key, value) => pack(issues(settingsOf(kind, name).shape[key].safeParse(open(value).v)));
globalThis.__whole = (kind, name, value) => pack(issues(settingsOf(kind, name).safeParse(open(value).v)));

const hook = (h) => { const headers = new Headers(h.headers); return { header: (n) => headers.get(n) ?? undefined, raw: h.raw, body: h.body }; };
// The arguments as the module's own function takes them. Its context is made in here.
const given = (path, args, call) => {
  if (path === "verify" || path === "hook") return [hook(args[0]), ...args.slice(1)];
  if (path === "pull" || path === "costs" || path === "adCosts") return [{ ...args[0], fetch: fetcher(call) }];
  if (path === "campaignOf") return [args[0], { ...args[1], fetch: fetcher(call) }];
  const last = args.at(-1);
  return last && typeof last === "object" && last.$context ? [...args.slice(0, -1), context(call, last.$context)] : args;
};
const owner = (kind, name, path) => { const m = find(kind, name); const i = path.lastIndexOf("."); return i < 0 ? m : at(m, path.slice(0, i)); };
globalThis.__sync = (kind, name, path, args) => pack({ v: at(find(kind, name), path).apply(owner(kind, name, path), given(path, open(args), 0)) });
const streams = new Map();
globalThis.__async = (call, kind, name, path, args) => {
  const done = (v) => __done(call, pack({ v }));
  const fail = (e) => __done(call, pack({ e: e instanceof Error ? e.message : String(e) }));
  (async () => {
    if (path === "pull") {
      const own = open(args)[0].$stream;
      if (!streams.has(own)) {
        const input = open(args)[0];
        // Every page's requests belong to the call that asked for that page.
        const s = { call };
        s.it = find(kind, name).pull({ ...input, fetch: (...a) => fetcher(s.call)(...a) });
        streams.set(own, s);
      }
      const s = streams.get(own);
      s.call = call;
      if (open(args)[0].$end) { streams.delete(own); await s.it.return?.(); return done({ done: true }); }
      const r = await s.it.next();
      if (r.done) streams.delete(own);
      return done({ done: r.done, value: r.value });
    }
    return done(await at(find(kind, name), path).apply(owner(kind, name, path), given(path, open(args), call)));
  })().catch(fail);
};
})();
`;
