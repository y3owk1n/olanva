import type { Condition, EventRule, FieldRule } from "./schema.js";

type Node = Record<string, unknown>;

// A value at a dotted path, or undefined.
export function at(root: unknown, path: string): unknown {
  let v: unknown = root;
  for (const k of path.split(".")) v = v !== null && typeof v === "object" ? (v as Node)[k] : undefined;
  return v;
}

// Own fields only. A path that named an object's prototype would change every object here.
function put(root: Node, path: string, value: unknown): void {
  const keys = path.split(".");
  if (keys.includes("__proto__")) return;
  let node = root;
  keys.slice(0, -1).forEach((k, i) => {
    if (!Object.hasOwn(node, k) || node[k] === null || typeof node[k] !== "object")
      node[k] = /^\d+$/.test(keys[i + 1]!) ? [] : {};
    node = node[k] as Node;
  });
  node[keys.at(-1)!] = value;
}

export function holds(c: Condition, event: unknown): boolean {
  const v = at(event, c.path);
  switch (c.op) {
    case "equals":
      return v === c.value;
    case "in":
      return c.values.includes(v as string | number | boolean);
    case "exists":
      return v !== undefined && v !== null && v !== "";
    case "missing":
      return v === undefined || v === null || v === "";
  }
}

type Transform = NonNullable<FieldRule["transforms"]>[number];

function transform(v: unknown, t: Transform, event: unknown): unknown {
  switch (t.op) {
    case "lowercase":
      return typeof v === "string" ? v.toLowerCase() : v;
    case "uppercase":
      return typeof v === "string" ? v.toUpperCase() : v;
    case "trim":
      return typeof v === "string" ? v.trim() : v;
    case "toNumber": {
      const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
      return typeof n === "number" && Number.isFinite(n) ? n : undefined;
    }
    case "toString":
      return v === undefined || v === null ? v : typeof v === "object" ? JSON.stringify(v) : String(v);
    case "multiply":
      return typeof v === "number" ? v * t.by : v;
    case "divide":
      return typeof v === "number" ? v / t.by : v;
    case "round":
      return typeof v === "number" ? Math.round(v * 10 ** t.digits) / 10 ** t.digits : v;
    case "default":
      return v === undefined || v === null || v === "" ? t.value : v;
    case "join":
      return Array.isArray(v) ? v.join(t.separator) : v;
    case "pick": {
      // From the value when it is a list, else from the event's products.
      const list = Array.isArray(v) ? v : at(event, "properties.products");
      return Array.isArray(list)
        ? list
            .map((p) => (p !== null && typeof p === "object" ? (p as Node)[t.field] : undefined))
            .filter((x) => x !== undefined)
        : undefined;
    }
  }
}

// The field rules of an event rule applied to a mapped payload (D21). A rule whose value ends
// up missing leaves the field as the module mapped it.
export function applyFields(payload: unknown, rules: readonly FieldRule[], event: unknown): void {
  if (payload === null || typeof payload !== "object") return;
  for (const r of rules) {
    if (r.when && !holds(r.when, event)) continue;
    let v = r.from !== undefined ? at(event, r.from) : r.value;
    for (const t of r.transforms ?? []) v = transform(v, t, event);
    if (v !== undefined) put(payload as Node, r.to, v);
  }
}

export const sendable = (rule: EventRule | undefined, event: unknown) => !rule?.when || holds(rule.when, event);
