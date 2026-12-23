import { z } from "zod";
import { defineSource, text, type Page, type SourceEvent } from "@olanva/plugin-kit";

// Pipedrive persons and deals, pulled (B221). The v2 lists filter by updated_since and sort by
// update_time, oldest first, with cursor pages. Auth, paging and limits from Pipedrive's guides
// read 2026-12-21. The item fields (emails, phones, won_time, person_id) are the v2 schema as
// summarised, not read verbatim. Not verified against a live company.
const PAGE = 500;

const settings = z.object({
  companyDomain: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{0,62}$/, "the part before .pipedrive.com")
    .meta({
      title: "Company domain",
      description: "The part before .pipedrive.com in your Pipedrive address, such as acme for acme.pipedrive.com.",
    }),
  persons: z.boolean().default(true).meta({ title: "Read people" }),
  deals: z.boolean().default(true).meta({ title: "Read deals" }),
  visitorField: z
    .string()
    .regex(/^[a-z0-9_]{1,60}$/)
    .optional()
    .meta({
      title: "Visitor id field",
      description:
        "Optional. The API key of the person field your forms fill with the visitor's id. In Pipedrive under Company settings, Data fields, it is in the field's menu.",
    }),
  formField: z
    .string()
    .regex(/^[A-Za-z0-9_[\].-]{1,80}$/)
    .optional()
    .meta({
      title: "Visitor id form field",
      description: "The hidden input's name in your forms, when it differs from the field's API key.",
    }),
  won: z
    .string()
    .min(1)
    .max(200)
    .default("Deal Won")
    .meta({ title: "Won deal event", description: "The event a deal won after connecting becomes." }),
});
type Settings = z.infer<typeof settings>;
type Cursor = { persons?: number; deals?: number };
type Item = Record<string, any>;

const time = (v: unknown): number | undefined => {
  const s = text(v);
  if (!s) return undefined;
  // v1 wrote "YYYY-MM-DD HH:MM:SS" in UTC. v2 writes RFC 3339.
  const t = Date.parse(/^\d{4}-\d\d-\d\d \d/.test(s) ? `${s.replace(" ", "T")}Z` : s);
  return Number.isFinite(t) ? t : undefined;
};
const iso = (ms: number) => new Date(ms).toISOString();
// RFC 3339 without fractions, as updated_since takes it.
const since = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
// The primary value of a v2 list such as emails, else the first.
const primary = (list: unknown) => {
  const xs = Array.isArray(list) ? (list as { value?: unknown; primary?: boolean }[]) : [];
  return text((xs.find((x) => x?.primary) ?? xs[0])?.value);
};

async function call(base: string, token: string, fetch: typeof globalThis.fetch, path: string): Promise<any> {
  const res = await fetch(`${base}${path}`, { headers: { "x-api-token": token, accept: "application/json" } });
  const out: any = await res.json().catch(() => ({}));
  if (res.status === 401)
    throw new Error("Pipedrive refused the API token. Copy it again from Personal preferences, API");
  if (res.status === 429)
    throw new Error(
      "Pipedrive asked to slow down, or the day's API budget is spent. The next pull continues from here",
    );
  if (!res.ok || out?.success === false)
    throw new Error(`Pipedrive answered ${res.status}: ${text(out?.error) ?? "no message"}`);
  return out;
}

// Items of one list changed since `from`, page by page.
async function* changed(
  base: string,
  token: string,
  fetch: typeof globalThis.fetch,
  list: "persons" | "deals",
  from: number,
): AsyncGenerator<Item[]> {
  let cursor: string | undefined;
  do {
    const q = new URLSearchParams({
      updated_since: since(from),
      sort_by: "update_time",
      sort_direction: "asc",
      limit: String(PAGE),
      ...(cursor && { cursor }),
    });
    const r = await call(base, token, fetch, `/api/v2/${list}?${q}`);
    const items: Item[] = Array.isArray(r.data) ? r.data : [];
    if (items.length) yield items;
    cursor = text(r.additional_data?.next_cursor);
  } while (cursor);
}

function personEvent(p: Item, s: Settings, start: number): SourceEvent | undefined {
  const id = text(p["id"]);
  if (!id) return undefined;
  const modified = time(p["update_time"]) ?? start;
  const traits = Object.fromEntries(
    Object.entries({
      email: primary(p["emails"]),
      phone: primary(p["phones"]),
      firstName: text(p["first_name"]),
      lastName: text(p["last_name"]),
      name: text(p["name"]),
    }).filter(([, v]) => v),
  );
  const record = `person:${id}`;
  const visitor = s.visitorField ? text(p["custom_fields"]?.[s.visitorField]) : undefined;
  return {
    type: "identify",
    dedupKey: `${record}:${modified}`,
    record,
    timestamp: iso(modified),
    ...(visitor && { anonymousId: visitor }),
    traits,
    context: { externalIds: [{ type: "pipedrive_id", id }] },
  };
}

function dealEvent(d: Item, s: Settings, start: number): SourceEvent | undefined {
  const id = text(d["id"]);
  const won = time(d["won_time"]);
  if (!id || d["status"] !== "won" || won === undefined || won < start) return undefined;
  const person = text(d["person_id"]);
  const value = typeof d["value"] === "number" ? d["value"] : Number(d["value"]);
  return {
    type: "track",
    event: s.won,
    dedupKey: `deal:${id}:won`,
    timestamp: iso(won),
    properties: {
      deal_id: id,
      order_id: id,
      ...(text(d["title"]) && { name: d["title"] }),
      ...(Number.isFinite(value) && { value }),
      ...(text(d["currency"]) && { currency: d["currency"] }),
      ...(text(d["pipeline_id"]) && { pipeline: text(d["pipeline_id"]) }),
    },
    // With nobody on it, it is still money won.
    context: { externalIds: person ? [{ type: "pipedrive_id", id: person }] : [], deal: { pipedrive_id: id } },
  };
}

export const pipedrive = defineSource({
  name: "pipedrive",
  title: "Pipedrive",
  kind: "pull",
  ownIds: ["pipedrive_id"],
  crm: true,
  settings,
  secrets: ["apiToken"],
  guide: [
    "In Pipedrive, open your account menu, Company settings, Personal preferences, API",
    "Copy your personal API token",
  ],
  async *pull({ cursor, start, settings: s, secrets, fetch }): AsyncGenerator<Page> {
    const token = secrets["apiToken"];
    if (!token) throw new Error("no Pipedrive API token saved");
    const base = `https://${s.companyDomain}.pipedrive.com`;
    // A token works for one company, so the domain names the account read (B187).
    const account = s.companyDomain;
    const at: Cursor = { ...(cursor as Cursor | null) };
    const begin = start.getTime();
    // Ties at the newest time are read again next time, as the same events.
    const newest = (items: Item[], from: number) =>
      items.reduce((n, x) => Math.max(n, time(x["update_time"]) ?? n), from);
    // People read in this pull. A won deal's person not among them is fetched, so the win carries an email to match.
    const seen = new Set<string>();
    if (s.persons) {
      for await (const items of changed(base, token, fetch, "persons", at.persons ?? begin)) {
        at.persons = newest(items, at.persons ?? begin);
        for (const p of items) if (text(p["id"])) seen.add(text(p["id"])!);
        yield {
          events: items.map((p) => personEvent(p, s, begin)).filter((e): e is SourceEvent => !!e),
          rejected: [],
          cursor: { ...at },
          account,
        };
      }
    }
    if (s.deals) {
      for await (const items of changed(base, token, fetch, "deals", at.deals ?? begin)) {
        at.deals = newest(items, at.deals ?? begin);
        const events: SourceEvent[] = [];
        for (const d of items) {
          const e = dealEvent(d, s, begin);
          if (e) events.push(e);
        }
        const missing = [
          ...new Set(
            items
              .filter((d) => events.some((e) => e.dedupKey === `deal:${text(d["id"])}:won`))
              .flatMap((d) => text(d["person_id"]) ?? []),
          ),
        ].filter((id) => !seen.has(id));
        const people: SourceEvent[] = [];
        // The v2 list takes up to 100 ids at a time.
        for (let i = 0; i < missing.length; i += 100) {
          const r = await call(
            base,
            token,
            fetch,
            `/api/v2/persons?${new URLSearchParams({ ids: missing.slice(i, i + 100).join(",") })}`,
          );
          for (const p of Array.isArray(r.data) ? (r.data as Item[]) : []) {
            const e = personEvent(p, s, begin);
            if (e) people.push(e);
          }
        }
        for (const id of missing) seen.add(id);
        yield { events: [...people, ...events], rejected: [], cursor: { ...at }, account };
      }
    }
  },
});
