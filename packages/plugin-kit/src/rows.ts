// Events and profiles as warehouse rows (D34).

export type ColType = "text" | "number" | "boolean" | "timestamp";
// A table's columns. A type the loader did not make comes back as the warehouse names it.
export type Columns = Record<string, ColType | string>;
export type Value = string | number | boolean | null;
export type Row = Record<string, Value>;
export type TableRow = { table: string; row: Row; types: Record<string, ColType> };

export const MAX_NAME = 63;
export const MAX_EVENT_TABLES = 500;
export const MAX_COLUMNS = 1000;
const DEPTH = 3;

export const FIXED_TABLES = ["tracks", "identifies", "pages", "screens", "groups", "aliases", "profiles"] as const;
const BY_TYPE: Record<string, string> = {
  track: "tracks",
  identify: "identifies",
  page: "pages",
  screen: "screens",
  group: "groups",
  alias: "aliases",
};

// Lowercase snake case, a-z0-9_ only, never empty, never a leading digit.
export function clean(name: string, max = MAX_NAME): string {
  let s = name
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (!s) s = "_";
  if (/^[0-9]/.test(s)) s = `_${s}`;
  return s.slice(0, max);
}

export function eventTable(event: string): string {
  const t = clean(event);
  return (FIXED_TABLES as readonly string[]).includes(t) ? `${t.slice(0, MAX_NAME - 6)}_event` : t;
}

function typeOf(v: unknown): ColType {
  return typeof v === "number" ? "number" : typeof v === "boolean" ? "boolean" : "text";
}

// Objects flatten with _, three levels deep. Arrays and anything deeper are JSON text. A null or
// absent value makes no column.
export function flatten(
  obj: unknown,
  prefix: string,
  out: Map<string, Value> = new Map(),
  depth = 0,
): Map<string, Value> {
  if (typeof obj !== "object" || obj === null || Array.isArray(obj)) return out;
  for (const [k, v] of Object.entries(obj)) {
    if (v === null || v === undefined) continue;
    const name = clean(prefix ? `${prefix}_${k}` : k);
    if (typeof v === "object" && !Array.isArray(v) && depth < DEPTH - 1) flatten(v, name, out, depth + 1);
    else if (typeof v === "object") out.set(name, JSON.stringify(v));
    else if (!out.has(name)) out.set(name, v as Value);
  }
  return out;
}

// Adds values under their own names, or with a prefix where a column of the row has the name.
function put(row: Row, types: Record<string, ColType>, values: Map<string, Value>, prefix: string) {
  for (const [k, v] of values) {
    const name = k in row ? clean(`${prefix}_${k}`) : k;
    if (name in row) continue;
    row[name] = v;
    types[name] = typeOf(v);
  }
}

export type LineMeta = { id: string; source: string; receivedAt: Date; at: Date; personKey: string };

// The rows an event makes: one in its type's table, and for a track one more in its own table.
export function eventRows(body: Record<string, any>, m: LineMeta): TableRow[] {
  const table = BY_TYPE[String(body["type"])];
  if (!table) return [];
  const row: Row = {
    id: m.id,
    person_key: m.personKey,
    source_id: m.source,
    received_at: m.receivedAt.toISOString(),
    timestamp: m.at.toISOString(),
    anonymous_id: body["anonymousId"] ?? null,
    user_id: body["userId"] ?? null,
  };
  const types: Record<string, ColType> = {
    id: "text",
    person_key: "text",
    source_id: "text",
    received_at: "timestamp",
    timestamp: "timestamp",
    anonymous_id: "text",
    user_id: "text",
  };
  put(row, types, flatten(body["context"], "context"), "context");
  const own = (r: Row, t: Record<string, ColType>, extra: Record<string, Value>) => {
    for (const [k, v] of Object.entries(extra)) {
      r[k] = v;
      t[k] = "text";
    }
  };
  switch (body["type"]) {
    case "track": {
      own(row, types, { event: clean(String(body["event"])), event_text: String(body["event"]) });
      const mine = { ...row };
      const myTypes = { ...types };
      put(mine, myTypes, flatten(body["properties"], ""), "properties");
      return [
        { table, row, types },
        { table: eventTable(String(body["event"])), row: mine, types: myTypes },
      ];
    }
    case "identify":
      put(row, types, flatten(body["traits"], ""), "traits");
      break;
    case "group":
      own(row, types, { group_id: String(body["groupId"]) });
      put(row, types, flatten(body["traits"], ""), "traits");
      break;
    case "page":
    case "screen":
      own(row, types, { name: body["name"] ?? null });
      put(row, types, flatten(body["properties"], ""), "properties");
      break;
    case "alias":
      own(row, types, { previous_id: String(body["previousId"]) });
      break;
  }
  return [{ table, row, types }];
}

export type ProfileData = {
  id: string;
  mergedInto: string | null;
  createdAt: Date;
  updatedAt: Date;
  ids: { type: string; value: string }[];
  traits: Record<string, unknown>;
};

export function profileRow(p: ProfileData): TableRow {
  const row: Row = {
    id: p.id,
    merged_into: p.mergedInto,
    created_at: p.createdAt.toISOString(),
    updated_at: p.updatedAt.toISOString(),
    user_id: p.ids.find((i) => i.type === "user_id")?.value ?? null,
    identifiers: JSON.stringify(p.ids.map((i) => ({ type: i.type, value: i.value }))),
  };
  const types: Record<string, ColType> = {
    id: "text",
    merged_into: "text",
    created_at: "timestamp",
    updated_at: "timestamp",
    user_id: "text",
    identifiers: "text",
  };
  put(row, types, flatten(p.traits, ""), "traits");
  return { table: "profiles", row, types };
}

export type Plan = {
  // Tables to create and columns to add, before writing.
  create: Map<string, Record<string, ColType>>;
  add: Map<string, Record<string, ColType>>;
  rows: Map<string, Row[]>;
  dropped: { rows: number; values: number };
};

// Places rows against the tables the warehouse has (B100, B101). A value whose type differs from
// its column's goes to <column>_<type>. Past the caps a row or value is dropped and counted.
export function place(rows: TableRow[], existing: Record<string, Columns>): Plan {
  const plan: Plan = { create: new Map(), add: new Map(), rows: new Map(), dropped: { rows: 0, values: 0 } };
  const cols = (t: string): Columns | undefined => plan.create.get(t) ?? existing[t];
  let eventTables = Object.keys(existing).filter((t) => !(FIXED_TABLES as readonly string[]).includes(t)).length;
  for (const { table, row, types } of rows) {
    if (!cols(table)) {
      const fixed = (FIXED_TABLES as readonly string[]).includes(table);
      if (!fixed && eventTables >= MAX_EVENT_TABLES) {
        plan.dropped.rows++;
        continue;
      }
      if (!fixed) eventTables++;
      plan.create.set(table, {});
    }
    const have = cols(table)!;
    const out: Row = {};
    for (const [name, v] of Object.entries(row)) {
      const t = types[name]!;
      let col = name;
      // A null fits any column. Only a fixed column is ever null, so it is still made.
      if (v === null && have[col] !== undefined) continue;
      if (have[col] !== undefined && have[col] !== t) col = `${name.slice(0, MAX_NAME - t.length - 1)}_${t}`;
      if (have[col] === undefined) {
        if (Object.keys(have).length >= MAX_COLUMNS) {
          plan.dropped.values++;
          continue;
        }
        have[col] = t;
        if (!plan.create.has(table)) plan.add.set(table, { ...plan.add.get(table), [col]: t });
      } else if (have[col] !== t) {
        // Its suffixed column has another type too: not written.
        plan.dropped.values++;
        continue;
      }
      out[col] = v;
    }
    plan.rows.set(table, [...(plan.rows.get(table) ?? []), out]);
  }
  // A table made here starts from the columns its rows need, id first.
  for (const [t, c] of plan.create) plan.create.set(t, { id: "text", ...c } as Record<string, ColType>);
  return plan;
}
