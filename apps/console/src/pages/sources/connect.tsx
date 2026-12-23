import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { useNavigate } from "react-router";
import { SettingFields, readSettings, words } from "@/components/setting-fields";
import { TextField } from "@/components/text-field";
import { Button } from "@/components/ui/button";
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { FieldGroup } from "@/components/ui/field";
import { type Connector, call, shortName } from "@/lib/api";
import { useSources } from "@/lib/sources";
import { showError, useWorkspace } from "@/lib/workspace";

export const NAME = /^[a-z][a-z0-9_-]{0,62}$/;

// D27: an app that sends its own records, with its secret saved in a new connection (D32).
export function AppForm({ module, onBack, onDone }: { module: Connector; onBack: () => void; onDone: () => void }) {
  const { path } = useWorkspace();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const taken = new Set((useSources().data ?? []).map((s) => s.name));
  const own = shortName(module.name);
  const free = [own, ...Array.from({ length: 50 }, (_, i) => `${own}-${i + 2}`)].find((n) => !taken.has(n)) ?? own;

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const name = String(f.get("__name") ?? "").trim();
    if (!NAME.test(name))
      return showError(new Error("A name is lowercase letters, digits, - and _, starting with a letter"));
    const secrets = Object.fromEntries(module.secrets.map((k) => [k, String(f.get(`__secret_${k}`) ?? "").trim()]));
    const connection = `${name}-${Date.now().toString(36)}`;
    setBusy(true);
    try {
      if (module.secrets.length)
        await call("PUT", `${path}/connections/${connection}`, { module: module.name, secrets });
      const r = await call<{ source: { id: string } }>("POST", `${path}/sources`, {
        name,
        type: "connector",
        module: module.name,
        ...(module.secrets.length > 0 && { connection }),
        settings: readSettings(module.settings, f),
      });
      await qc.invalidateQueries({ queryKey: ["sources", path] });
      onDone();
      void navigate(`../sources/${r.source.id}`, { relative: "path" });
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="grid gap-5">
      <DialogHeader>
        <DialogTitle>
          {module.name === "any-webhook" || module.name === "signed-webhook"
            ? "Connect an app by webhook"
            : `Connect ${module.title}`}
        </DialogTitle>
        <DialogDescription>
          {module.kind === "costs"
            ? "What each campaign costs, next to what it brought. Olanva only reads, and changes nothing there."
            : module.kind === "page"
              ? "Your Olanva tag does this by itself on every page. There is nothing else to add."
              : "Its records arrive as events, like any other source."}
        </DialogDescription>
      </DialogHeader>
      <FieldGroup>
        {module.guide.length > 0 && (
          <ol
            aria-label={`Where to find ${module.title}'s settings`}
            className="grid gap-2 rounded-lg border bg-muted/50 p-3 text-sm"
          >
            {module.guide.map((g, i) => (
              <li key={g} className="flex gap-2.5">
                <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-background text-xs font-medium tabular-nums ring-1 ring-border">
                  {i + 1}
                </span>
                {g}
              </li>
            ))}
          </ol>
        )}
        <TextField
          key={free}
          label="Name"
          name="__name"
          required
          defaultValue={free}
          hint={
            free === own
              ? "Lowercase, as it shows in your lists."
              : `You have a ${module.title} already, so give this one a name you'll know it by.`
          }
        />
        {module.secrets.map((k) => (
          <TextField
            key={k}
            label={words(k)}
            name={`__secret_${k}`}
            type="password"
            required
            hint="Stored sealed. Only its last four characters are shown again."
          />
        ))}
        <SettingFields schema={module.settings} />
      </FieldGroup>
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onBack}>
          Back
        </Button>
        <Button type="submit" disabled={busy}>
          Connect
        </Button>
      </DialogFooter>
    </form>
  );
}
