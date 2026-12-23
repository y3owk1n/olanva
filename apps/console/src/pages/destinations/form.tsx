import { useQueryClient } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";
import { type FormEvent, useState } from "react";
import { useNavigate } from "react-router";
import { toast } from "sonner";
import { Reveal } from "@/components/reveal";
import { KindIcon, does } from "@/components/tool-icon";
import { Button } from "@/components/ui/button";
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { type Destination, type Module, call, shortName } from "@/lib/api";
import { useConnections } from "@/lib/tools";
import { showError, useDraft, useWorkspace } from "@/lib/workspace";

const NAME = /^[a-z][a-z0-9_-]{0,62}$/;

// Settings from the module's JSON Schema. Secrets go to the connection, never the config (B124).
export function DestinationForm({
  module,
  name,
  current,
  onDone,
  onBack,
}: {
  module: Module;
  name?: string;
  current?: Destination;
  onDone: () => void;
  onBack?: () => void;
}) {
  const { ws, path } = useWorkspace();
  const draft = useDraft();
  const connections = useConnections();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const props = Object.entries(module.settings.properties ?? {});
  const required = new Set(module.settings.required ?? []);
  const conn = connections.data?.find((c) => c.name === (current?.connection ?? name));
  // The tool's own name, or the next free one. Only a second of the same tool needs a better one.
  const [typed, setTyped] = useState<string>();
  const taken = draft.data?.config.destinations ?? {};
  const own = shortName(module.name);
  const free = [own, ...Array.from({ length: 50 }, (_, i) => `${own}-${i + 2}`)].find((n) => !taken[n]) ?? own;
  const called = typed ?? free;

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const key = name ?? called.trim();
    if (!NAME.test(key)) return toast.error("A name is small letters, digits, - and _, starting with a letter");
    if (!name && draft.data?.config.destinations[key]) return toast.error(`There is already one named ${key}`);
    const settings: Record<string, unknown> = {};
    const secrets: Record<string, string> = {};
    for (const [k, s] of props) {
      if (s.type === "boolean") {
        settings[k] = f.get(k) === "on";
        continue;
      }
      const raw = String(f.get(k) ?? "").trim();
      if (!raw) continue;
      if (module.secrets.includes(k)) secrets[k] = raw;
      else if (s.type === "object")
        settings[k] = Object.fromEntries(
          raw
            .split("\n")
            .map((l) => l.split(/:(.*)/s).map((x) => x.trim()))
            .filter(([h, v]) => h && v),
        );
      else if (s.type === "array")
        settings[k] = raw
          .split(",")
          .map((x) => x.trim())
          .filter(Boolean);
      else settings[k] = s.type === "number" || s.type === "integer" ? Number(raw) : raw;
    }
    setBusy(true);
    // New secrets go in a new connection, copied from the old one, so they reach the vendor only when the draft is published (D32).
    let connection = current?.connection;
    if (Object.keys(secrets).length) {
      const fresh = `${key}-${Date.now().toString(36)}`;
      try {
        await call("PUT", `${path}/connections/${fresh}`, {
          module: module.name,
          secrets,
          ...(connection ? { copyFrom: connection } : {}),
        });
        await qc.invalidateQueries({ queryKey: ["connections", path] });
        connection = fresh;
      } catch (err) {
        setBusy(false);
        return showError(err);
      }
    }
    try {
      await draft.save.mutateAsync((c) => {
        c.destinations[key] = {
          ...(current ?? {
            purposes: [...module.purposes],
            enabled: true,
            ...(module.onlyNamed && { events: { [ws.kind === "leads" ? "Lead Created" : module.onlyNamed]: {} } }),
          }),
          module: module.name,
          settings,
          ...(connection ? { connection } : {}),
        } as Destination;
        return c;
      });
      toast.success(
        name
          ? "Saved to the draft. Nothing changes until it is published"
          : `${module.title} added to the draft. Publish to start sending`,
      );
      onDone();
      if (!name) void navigate(key);
      if (module.checks && Object.keys(secrets).length) await checkConnection(path, key);
    } catch {
      // useDraft has already said why.
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="grid gap-5">
      {onBack && (
        <button
          type="button"
          onClick={onBack}
          className="-mb-2 inline-flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="size-4" /> All tools
        </button>
      )}
      <DialogHeader className="flex-row items-center gap-3">
        <KindIcon module={module} className="size-11" />
        <div className="grid gap-0.5 text-left">
          <DialogTitle>{name ? `${module.title} settings` : `Add ${module.title}`}</DialogTitle>
          <DialogDescription>{does(module)}</DialogDescription>
        </div>
      </DialogHeader>
      {module.guide.length > 0 && (
        <section
          aria-label={`Where to find ${module.title}'s settings`}
          className="rounded-lg border bg-muted/50 px-4 py-3 text-sm"
        >
          <p className="mb-1.5 font-medium">Where to find these</p>
          <ol className="grid list-decimal gap-1.5 pl-5 text-muted-foreground">
            {module.guide.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
        </section>
      )}
      {props.map(([k, s]) => {
        const secret = module.secrets.includes(k);
        const value = current?.settings[k];
        if (s.type === "boolean")
          return (
            <div key={k} className="grid gap-1.5">
              <div className="flex items-center gap-3">
                <Switch id={`d-${k}`} name={k} defaultChecked={(value ?? s.default) === true} />
                <Label htmlFor={`d-${k}`}>{s.title ?? k}</Label>
              </div>
              {s.description && <p className="text-sm text-muted-foreground">{s.description}</p>}
            </div>
          );
        return (
          <div key={k} className="grid gap-2">
            <Label htmlFor={`d-${k}`}>
              {s.title ?? k}
              {!required.has(k) && s.default === undefined && (
                <span className="font-normal text-muted-foreground"> optional</span>
              )}
            </Label>
            {s.type === "object" ? (
              <Textarea
                id={`d-${k}`}
                name={k}
                rows={3}
                placeholder={Object.entries((s.examples?.[0] ?? { name: "value" }) as Record<string, string>)
                  .map(([h, v]) => `${h}: ${v}`)
                  .join("\n")}
                defaultValue={
                  value
                    ? Object.entries(value as Record<string, string>)
                        .map(([h, v]) => `${h}: ${v}`)
                        .join("\n")
                    : ""
                }
              />
            ) : s.enum ? (
              <Select
                name={k}
                defaultValue={value === undefined ? undefined : String(value)}
                required={required.has(k)}
              >
                <SelectTrigger id={`d-${k}`} className="w-full">
                  <SelectValue placeholder="Choose one" />
                </SelectTrigger>
                <SelectContent>
                  {s.enum.map((v) => (
                    <SelectItem key={String(v)} value={String(v)}>
                      {String(v)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <Input
                id={`d-${k}`}
                name={k}
                type={secret ? "password" : s.format === "uri" ? "url" : "text"}
                autoComplete="off"
                required={required.has(k) && s.default === undefined && !secret}
                placeholder={
                  secret && conn?.hints[k]
                    ? `Saved, ends in ${conn.hints[k]}. Type to replace`
                    : s.default !== undefined
                      ? String(s.default)
                      : ""
                }
                defaultValue={
                  secret || value === undefined ? "" : Array.isArray(value) ? value.join(", ") : String(value)
                }
              />
            )}
            {s.description && (
              <p className="text-sm text-muted-foreground">{s.description.replace(/^Optional\.\s*/, "")}</p>
            )}
          </div>
        );
      })}
      {!name && (
        <Reveal label={`Called ${called}`}>
          <div className="mt-2 grid gap-2">
            <Label htmlFor="d-name">Name</Label>
            <Input id="d-name" value={called} onChange={(e) => setTyped(e.target.value)} required autoComplete="off" />
            <p className="text-sm text-muted-foreground">
              How you tell two of the same tool apart, such as {shortName(module.name)}-eu. Small letters, digits and
              dashes.
            </p>
          </div>
        </Reveal>
      )}
      <DialogFooter>
        <Button type="submit" disabled={busy}>
          {name ? "Save to draft" : "Add to draft"}
        </Button>
      </DialogFooter>
    </form>
  );
}

// The credentials checked against the vendor, without sending an event (D19).
export async function checkConnection(path: string, name: string) {
  try {
    const r = await call<{ ok: boolean | null; message: string }>("POST", `${path}/destinations/${name}/check`);
    if (r.ok) toast.success(r.message);
    else if (r.ok === false) toast.error(r.message, { duration: 15_000 });
    else toast(r.message);
  } catch (err) {
    showError(err);
  }
}
