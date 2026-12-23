import { useQueryClient } from "@tanstack/react-query";
import { FileSpreadsheet, Globe, type LucideIcon, Plus, Server, Webhook } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { Logo } from "@/components/logo";
import { MakerBadge } from "@/components/maker-badge";
import { TextField } from "@/components/text-field";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { FieldGroup } from "@/components/ui/field";
import { type Connector, call, mayUse } from "@/lib/api";
import { useAsked } from "@/lib/asked";
import { HOOKS } from "@/lib/sources";
import { useConnectors } from "@/lib/tools";
import { can, showError, useWorkspace } from "@/lib/workspace";
import { AppForm, NAME } from "@/pages/sources/connect";

type Pick_ = { kind: "browser" | "server" } | { kind: "app"; module: Connector };

// One catalogue for every kind of source, like adding a destination.
// Only an owner adds a site, server or app. A marketer may import a file.
export function AddSource() {
  const { ws } = useWorkspace();
  const manage = can(ws, "manage");
  // Only the ones an admin lets this workspace use (B245).
  const all = useConnectors();
  const connectors = { data: all.data?.filter((c) => mayUse(c, ws.id)) };
  const navigate = useNavigate();
  const [open, setOpen] = useAsked("add");
  const [picked, setPicked] = useState<Pick_>();
  const [search, setSearch] = useState("");
  const apps = (connectors.data ?? []).filter((c) => !HOOKS.includes(c.name));
  const [any, signed] = HOOKS.map((n) => connectors.data?.find((c) => c.name === n));
  // The tools page sends an owner here with the app picked (B244).
  const [params, setParams] = useSearchParams();
  const add = params.get("add");
  const asked = manage ? connectors.data?.find((c) => c.name === add) : undefined;
  useEffect(() => {
    if (!asked) return;
    setPicked({ kind: "app", module: asked });
    setOpen(true);
    setParams({}, { replace: true });
  }, [asked, setOpen, setParams]);
  const row = (
    Icon: LucideIcon | string,
    title: string,
    what: string,
    value: string,
    onSelect: () => void,
    plugin = false,
  ) => (
    <CommandItem key={value} value={value} onSelect={onSelect} className="gap-3 py-2">
      {typeof Icon === "string" ? (
        <Logo name={Icon} title={title} className="size-8" />
      ) : (
        <Logo name={undefined} icon={Icon} className="size-8" />
      )}
      <span className="min-w-0">
        <span className="block truncate font-medium">{title}</span>
        <span className="block truncate text-xs text-muted-foreground">{what}</span>
      </span>
      {plugin && <MakerBadge plugin className="ml-auto" />}
    </CommandItem>
  );
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) {
          setPicked(undefined);
          setSearch("");
        }
      }}
    >
      <DialogTrigger asChild>
        <Button>
          <Plus /> Add source
        </Button>
      </DialogTrigger>
      <DialogContent
        className={picked ? "max-h-[90dvh] overflow-y-auto sm:max-w-lg" : "gap-0 overflow-hidden p-0 sm:max-w-lg"}
      >
        {!picked ? (
          <>
            <DialogHeader className="px-5 pt-5 pb-3">
              <DialogTitle>Add source</DialogTitle>
              <DialogDescription>
                {manage
                  ? "Pick where events come from."
                  : "An owner adds sites, servers and apps. You can import a file."}
              </DialogDescription>
            </DialogHeader>
            <Command label="Search sources" className="rounded-none border-t bg-card">
              <CommandInput placeholder="Search sources" value={search} onValueChange={setSearch} />
              <CommandList className="max-h-[min(60dvh,28rem)]">
                <CommandEmpty className="grid justify-items-center gap-3 px-6 py-8 text-center text-sm">
                  <p>
                    <span className="font-medium">{search.trim() || "That app"} isn&apos;t listed yet.</span>
                    <span className="mt-1 block text-muted-foreground">
                      If it can send webhooks, connect it that way. It finds who and how much by itself.
                    </span>
                  </p>
                  {manage && any && (
                    <Button size="sm" variant="outline" onClick={() => setPicked({ kind: "app", module: any })}>
                      Connect by webhook
                    </Button>
                  )}
                </CommandEmpty>
                <CommandGroup heading="Your own">
                  {manage &&
                    row(Globe, "Your website", "Visits, clicks, forms and orders", "website site shop store", () =>
                      setPicked({ kind: "browser" }),
                    )}
                  {manage &&
                    row(
                      Server,
                      "Your server",
                      "Orders, sign-ups and closed sales from your backend",
                      "server backend api",
                      () => setPicked({ kind: "server" }),
                    )}
                  {row(
                    FileSpreadsheet,
                    "A CSV file",
                    "Customers from a spreadsheet, once",
                    "csv file import spreadsheet",
                    () => navigate("../import", { relative: "path" }),
                  )}
                </CommandGroup>
                {manage && apps.length > 0 && (
                  <CommandGroup heading="Apps">
                    {apps.map((c) =>
                      row(
                        c.name,
                        c.title,
                        c.about ??
                          (c.kind === "pull"
                            ? "Read every five minutes"
                            : c.kind === "costs"
                              ? "What each campaign costs, hourly"
                              : "Sends as things happen"),
                        `${c.title} app ${c.name}`,
                        () => setPicked({ kind: "app", module: c }),
                        !!c.plugin,
                      ),
                    )}
                  </CommandGroup>
                )}
                {manage && any && signed && (
                  <CommandGroup heading="Anything else">
                    {row(
                      Webhook,
                      "Any app that sends webhooks",
                      "Zapier, Make, a form, a checkout. It finds who and how much by itself",
                      "webhook any other app custom zapier make n8n automation",
                      () => setPicked({ kind: "app", module: any }),
                    )}
                    {row(
                      Webhook,
                      "An app that signs its webhooks",
                      "Checked against its secret. You say which field is which",
                      "webhook signed secret custom",
                      () => setPicked({ kind: "app", module: signed }),
                    )}
                  </CommandGroup>
                )}
              </CommandList>
            </Command>
          </>
        ) : picked.kind === "app" ? (
          <AppForm module={picked.module} onBack={() => setPicked(undefined)} onDone={() => setOpen(false)} />
        ) : (
          <OwnForm kind={picked.kind} onBack={() => setPicked(undefined)} onDone={() => setOpen(false)} />
        )}
      </DialogContent>
    </Dialog>
  );
}

// A website takes events only from its own addresses. A server gets a secret, shown once on its page.
function OwnForm({ kind, onBack, onDone }: { kind: "browser" | "server"; onBack: () => void; onDone: () => void }) {
  const { path } = useWorkspace();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const name = String(f.get("name") ?? "").trim();
    if (!NAME.test(name))
      return showError(new Error("A name is lowercase letters, digits, - and _, starting with a letter"));
    // shop.example reads as https://shop.example.
    const origins = String(f.get("origins") ?? "")
      .split(/[\s,]+/)
      .filter(Boolean)
      .map((o) => (/^https?:\/\//.test(o) ? o : `https://${o}`));
    setBusy(true);
    try {
      const r = await call<{ source: { id: string; secret?: string } }>("POST", `${path}/sources`, {
        name,
        type: kind,
        ...(kind === "browser" && { origins }),
      });
      await qc.invalidateQueries({ queryKey: ["sources", path] });
      onDone();
      void navigate(`../sources/${r.source.id}`, {
        relative: "path",
        state: r.source.secret ? { secret: r.source.secret } : null,
      });
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={submit} className="grid gap-5">
      <DialogHeader>
        <DialogTitle>{kind === "browser" ? "Add your website" : "Add your server"}</DialogTitle>
        <DialogDescription>
          {kind === "browser"
            ? "Next you get the tag for your site, and a check that it works."
            : "Next you get the keys your developer needs."}
        </DialogDescription>
      </DialogHeader>
      <FieldGroup>
        <TextField
          label="Name"
          name="name"
          required
          defaultValue={kind === "browser" ? "web" : "backend"}
          hint="Lowercase, as it shows in event lists."
        />
        {kind === "browser" && (
          <TextField
            label="Site address"
            name="origins"
            required
            placeholder="yoursite.com"
            hint="Events are taken only from here. Add a staging site after a comma."
          />
        )}
      </FieldGroup>
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onBack}>
          Back
        </Button>
        <Button type="submit" disabled={busy}>
          {kind === "browser" ? "Add website" : "Add server"}
        </Button>
      </DialogFooter>
    </form>
  );
}
