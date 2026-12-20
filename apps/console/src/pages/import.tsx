import { useState } from "react";
import { Link } from "react-router";
import { DEFAULT_CONSENT, type ConsentItem } from "@fluxwren/consent";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PageHeader } from "@/app/shell";
import { call } from "@/lib/api";
import { Failed, showError, useDraft, useWorkspace } from "@/lib/workspace";

type Kind = "skip" | "id" | "email" | "phone" | "userId" | "anonymousId" | "timestamp" | "event" | "consentAt" | "trait" | "property" | "externalId" | "consent";
const KINDS: [Kind, string][] = [
  ["skip", "Leave out"],
  ["id", "Row id"],
  ["email", "Email"],
  ["phone", "Phone"],
  ["userId", "User id"],
  ["anonymousId", "Anonymous id"],
  ["externalId", "Id in another tool"],
  ["trait", "Trait"],
  ["property", "Property"],
  ["timestamp", "When it happened"],
  ["event", "Event name"],
  ["consent", "Consent for a purpose"],
  ["consentAt", "When consent was given"],
];
const NAMED = new Set<Kind>(["trait", "property", "externalId", "consent"]);
const BASES: [string, string][] = [
  ["", "A column in the file"],
  ["contract", "A contract with each person"],
  ["legitimate_interest", "Legitimate interest"],
  ["consent_elsewhere", "Consent given elsewhere"],
];

type Preview = { columns: string[]; total: number; blocked: number; rows: { line: number; event: Record<string, any> | null; issues: { column?: string; message: string }[] }[] };
type Done = { imported: number; skipped: number; problems: { line: number; issues: { message: string }[] }[] };

// The header line only, quotes and all, to offer a choice per column. The server reads the rest.
function header(text: string): string[] {
  const line = text.replace(/^\uFEFF/, "").split(/\r?\n/, 1)[0] ?? "";
  const out: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') (field += '"'), i++;
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") out.push(field.trim()), (field = "");
    else field += c;
  }
  out.push(field.trim());
  return out.filter(Boolean);
}

const slug = (s: string) => s.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "").replace(/^(\d)/, "c$1").slice(0, 64) || "field";

// A first guess from the column's name. The marketer changes what is wrong.
function guess(column: string, type: "identify" | "track"): { kind: Kind; name: string } {
  const c = column.toLowerCase();
  const kind: Kind = /e-?mail/.test(c) ? "email" : /phone|mobile/.test(c) ? "phone" : /^user.?id$/.test(c) ? "userId" : /^(id|.* id)$/.test(c) && type === "track" ? "id" : /^(time|timestamp|date|when)$/.test(c) ? "timestamp" : /consent|opt.?in/.test(c) ? "consent" : type === "track" ? "property" : "trait";
  return { kind, name: kind === "consent" ? "marketing" : slug(column) };
}

// B188: a CSV mapped column by column, previewed, then imported on confirm.
export function ImportPage() {
  const { path } = useWorkspace();
  const draft = useDraft();
  const [file, setFile] = useState<{ name: string; text: string; columns: string[] }>();
  const [type, setType] = useState<"identify" | "track">("identify");
  const [map, setMap] = useState<Record<string, { kind: Kind; name: string }>>({});
  const [event, setEvent] = useState("");
  const [basis, setBasis] = useState("");
  const [purposes, setPurposes] = useState<string[]>([]);
  const [preview, setPreview] = useState<Preview>();
  const [done, setDone] = useState<Done>();
  const [busy, setBusy] = useState(false);

  if (draft.error) return <Failed error={draft.error} retry={() => draft.refetch()} />;
  const known = ((draft.data?.config.consent as ConsentItem | undefined) ?? DEFAULT_CONSENT).purposes;

  // Any change makes the preview stale, so the import always matches what was shown.
  const changed = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setPreview(undefined);
    setDone(undefined);
  };
  const spec = () => ({
    type,
    ...(type === "track" && event && { event }),
    columns: Object.fromEntries(Object.entries(map).map(([c, t]) => [c, NAMED.has(t.kind) ? `${t.kind}.${t.name}` : t.kind])),
    ...(basis && { basis: { kind: basis, purposes } }),
  });

  async function choose(f: File | undefined) {
    if (!f) return;
    const text = await f.text();
    const columns = header(text);
    setFile({ name: f.name, text, columns });
    setMap(Object.fromEntries(columns.map((c) => [c, guess(c, type)])));
    setPreview(undefined);
    setDone(undefined);
  }
  async function run<T>(route: string, extra: object, then: (r: T) => void) {
    setBusy(true);
    try {
      then(await call<T>("POST", `${path}${route}`, { csv: file!.text, file: file!.name, spec: spec(), ...extra }));
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  }

  const person = (e: Record<string, any>) => e["traits"]?.email ?? e["context"]?.traits?.email ?? e["traits"]?.phone ?? e["context"]?.traits?.phone ?? e["userId"] ?? e["anonymousId"] ?? e["context"]?.externalIds?.[0]?.id ?? "";
  return (
    <div className="grid max-w-5xl gap-10">
      <PageHeader title="Import a file" lede="People or events from a CSV file. Each row becomes one identify or track, as if a connected app had sent it." />
      <p>
        <Link to="../settings#sources" relative="path" className="text-sm underline">
          All sources
        </Link>
      </p>
      <section className="grid max-w-xl gap-4">
        <div className="grid gap-2">
          <Label htmlFor="csv">CSV file</Label>
          <Input id="csv" type="file" accept=".csv,text/csv" onChange={(e) => void choose(e.currentTarget.files?.[0])} />
          <p className="text-sm text-muted-foreground">The first line names the columns. Up to 100,000 rows.</p>
        </div>
        <fieldset className="grid gap-2">
          <legend className="mb-2 text-sm font-medium">Each row is</legend>
          {(
            [
              ["identify", "A person, with their traits"],
              ["track", "An event a person did"],
            ] as const
          ).map(([v, label]) => (
            <label key={v} className="flex items-center gap-2 text-sm">
              <input type="radio" name="type" checked={type === v} onChange={() => changed(setType)(v)} />
              {label}
            </label>
          ))}
        </fieldset>
        {type === "track" && (
          <div className="grid gap-2">
            <Label htmlFor="event">Event name</Label>
            <Input id="event" value={event} placeholder="Order Completed" onChange={(e) => changed(setEvent)(e.currentTarget.value)} />
            <p className="text-sm text-muted-foreground">Leave empty when a column holds each row's event name.</p>
          </div>
        )}
      </section>

      {file && (
        <section aria-labelledby="columns" className="grid gap-4">
          <h2 id="columns" className="text-xl font-semibold">
            What each column holds
          </h2>
          <div className="grid grid-cols-[minmax(8rem,max-content)_14rem_1fr] items-center gap-x-4 gap-y-2">
            {file.columns.map((c) => {
              const t = map[c] ?? { kind: "skip", name: slug(c) };
              return (
                <div key={c} className="contents">
                  <span className="font-mono text-[13px]">{c}</span>
                  <select aria-label={`What ${c} holds`} value={t.kind} onChange={(e) => changed(setMap)({ ...map, [c]: { ...t, kind: e.currentTarget.value as Kind } })} className="h-9 rounded-md border bg-transparent px-3 text-sm">
                    {KINDS.map(([k, label]) => (
                      <option key={k} value={k}>
                        {label}
                      </option>
                    ))}
                  </select>
                  {NAMED.has(t.kind) ? (
                    t.kind === "consent" ? (
                      <select aria-label={`Purpose of ${c}`} value={t.name} onChange={(e) => changed(setMap)({ ...map, [c]: { ...t, name: e.currentTarget.value } })} className="h-9 max-w-xs rounded-md border bg-transparent px-3 text-sm">
                        {[...new Set([t.name, ...known])].map((p) => (
                          <option key={p}>{p}</option>
                        ))}
                      </select>
                    ) : (
                      <Input aria-label={`Name for ${c}`} value={t.name} className="max-w-xs font-mono text-[13px]" onChange={(e) => changed(setMap)({ ...map, [c]: { ...t, name: e.currentTarget.value } })} />
                    )
                  ) : (
                    <span />
                  )}
                </div>
              );
            })}
          </div>
          <div className="grid max-w-xl gap-2">
            <Label htmlFor="basis">Where consent comes from</Label>
            <select id="basis" value={basis} onChange={(e) => changed(setBasis)(e.currentTarget.value)} className="h-9 rounded-md border bg-transparent px-3 text-sm">
              {BASES.map(([v, label]) => (
                <option key={v} value={v}>
                  {label}
                </option>
              ))}
            </select>
            {basis ? (
              <fieldset className="flex flex-wrap gap-4">
                <legend className="mb-1 text-sm text-muted-foreground">The purposes it covers</legend>
                {known.map((p) => (
                  <label key={p} className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={purposes.includes(p)} onChange={(e) => changed(setPurposes)(e.currentTarget.checked ? [...purposes, p] : purposes.filter((x) => x !== p))} />
                    {p}
                  </label>
                ))}
              </fieldset>
            ) : (
              <p className="text-sm text-muted-foreground">Map a column to consent for a purpose. A choice with no date column never outdates one made elsewhere.</p>
            )}
          </div>
          <div>
            <Button disabled={busy} onClick={() => void run<Preview>("/imports/preview", {}, setPreview)}>
              Preview
            </Button>
          </div>
        </section>
      )}

      {preview && (
        <section aria-labelledby="preview" className="grid gap-4">
          <h2 id="preview" className="text-xl font-semibold">
            The first {Math.min(100, preview.total)} of {preview.total} rows
          </h2>
          {preview.blocked > 0 && <p role="alert">{preview.blocked === 1 ? "1 row can't be imported and will be skipped." : `${preview.blocked} rows can't be imported and will be skipped.`}</p>}
          <table aria-label="Preview" className="w-full text-sm">
            <thead className="text-left text-muted-foreground">
              <tr>
                <th className="py-2 pr-4 font-normal">Line</th>
                <th className="py-2 pr-4 font-normal">Person</th>
                <th className="py-2 pr-4 font-normal">Becomes</th>
                <th className="py-2 font-normal">Issues</th>
              </tr>
            </thead>
            <tbody className="divide-y border-y">
              {preview.rows.map((r) => (
                <tr key={r.line} className="align-top">
                  <td className="py-2 pr-4 tabular-nums">{r.line}</td>
                  <td className="py-2 pr-4 font-mono text-[13px]">{r.event ? person(r.event) : ""}</td>
                  <td className="py-2 pr-4">{r.event ? (r.event["type"] === "track" ? r.event["event"] : "identify") : "skipped"}</td>
                  <td className="py-2">{r.issues.map((i) => (i.column ? `${i.column}: ${i.message}` : i.message)).join(". ")}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!done && (
            <div>
              <Button disabled={busy || preview.total === preview.blocked} onClick={() => void run<Done>("/imports", { confirmed: true }, setDone)}>
                Import {preview.total - preview.blocked} rows
              </Button>
            </div>
          )}
        </section>
      )}

      {done && (
        <section aria-labelledby="done" className="grid gap-2">
          <h2 id="done" className="text-xl font-semibold">
            Imported
          </h2>
          <p>
            {done.imported} rows imported{done.skipped ? `, ${done.skipped} skipped` : ""}. They reach profiles and destinations within a minute.
          </p>
        </section>
      )}
    </div>
  );
}
