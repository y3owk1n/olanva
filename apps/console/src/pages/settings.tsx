import { BuyersPicker, KindPicker } from "@/components/kind-picker";
import { SetupSettings } from "@/components/setup";
import { MoneySettings } from "@/components/money-settings";
import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Navigate, useSearchParams } from "react-router";
import { KeyRound } from "lucide-react";
import { toast } from "sonner";
import { Confirm } from "@/components/confirm";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { CopyButton } from "@/components/copy-button";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { FieldDescription, FieldGroup, Field as UiField, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemSeparator, ItemTitle } from "@/components/ui/item";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { PageHeader } from "@/app/shell";
import { call, get, type ApiKey, type MemberRow, type Role, type Workspace } from "@/lib/api";
import { ago } from "@/lib/format";
import { useAsked } from "@/lib/asked";
import { can, Failed, showError, useWorkspace } from "@/lib/workspace";
import { TextField } from "@/components/text-field";

const ROLES: Record<Role, string> = { owner: "Owner: everything, including people and sources", marketer: "Marketer: edits and publishes", privacy: "Privacy: reads, and erases people", viewer: "Viewer: reads only" };

export function Settings() {
  const [params, setParams] = useSearchParams();
  if (params.get("tab") === "sources") return <Navigate to="../sources" relative="path" replace />;
  return (
    <>
      <PageHeader title="Settings" />
      <Tabs value={params.get("tab") ?? "general"} onValueChange={(t) => setParams(t === "general" ? {} : { tab: t })}>
        <TabsList className="mb-6">
          <TabsTrigger value="general">General</TabsTrigger>
          <TabsTrigger value="money">Money</TabsTrigger>
          <TabsTrigger value="people">People</TabsTrigger>
          <TabsTrigger value="keys">API keys</TabsTrigger>
        </TabsList>
        <TabsContent value="general">
          <WorkspaceSettings />
          <SetupSettings />
        </TabsContent>
        <TabsContent value="money">
          <MoneySettings />
        </TabsContent>
        <TabsContent value="people">
          <Members />
        </TabsContent>
        <TabsContent value="keys">
          <Keys />
        </TabsContent>
      </Tabs>
    </>
  );
}

export function Section({ id, title, lede, action, children }: { id: string; title: string; lede?: string | undefined; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section aria-labelledby={id}>
      {/* The tab already names the section on screen. */}
      <h2 id={id} className="sr-only">
        {title}
      </h2>
      {(lede || action) && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          {lede ? <p className="max-w-[62ch] text-sm text-muted-foreground">{lede}</p> : <span />}
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

function WorkspaceSettings() {
  const { ws } = useWorkspace();
  const qc = useQueryClient();
  const owner = can(ws, "manage");
  async function set(change: Partial<Pick<Workspace, "kind" | "buyers" | "approvals">>) {
    try {
      await call("PUT", `/w/${ws.id}/settings`, change);
      await Promise.all([qc.invalidateQueries({ queryKey: ["workspaces"] }), qc.invalidateQueries({ queryKey: ["draft"] }), qc.invalidateQueries({ queryKey: ["checklist"] })]);
      toast.success("Saved");
    } catch (err) {
      showError(err);
    }
  }
  return (
    <Section id="ws" title="Workspace" lede={owner ? undefined : "Only an owner changes these."}>
      <FieldGroup className="max-w-xl rounded-xl border bg-card p-5">
        <UiField>
          <KindPicker kind={ws.kind} disabled={!owner} onChange={(kind) => set({ kind })} />
        </UiField>
        <UiField>
          <BuyersPicker buyers={ws.buyers} disabled={!owner} onChange={(buyers) => set({ buyers })} />
        </UiField>
        <UiField>
          <FieldLabel htmlFor="approvals">Approval before publishing</FieldLabel>
          <Select value={ws.approvals} disabled={!owner} onValueChange={(v) => set({ approvals: v as Workspace["approvals"] })}>
            <SelectTrigger id="approvals">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="off">Not needed</SelectItem>
              <SelectItem value="protected">For ad platforms, conversion events and consent</SelectItem>
              <SelectItem value="all">For every change</SelectItem>
            </SelectContent>
          </Select>
          <FieldDescription>Someone other than the author approves.</FieldDescription>
        </UiField>
      </FieldGroup>
    </Section>
  );
}

function Members() {
  const { ws, path } = useWorkspace();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["members", path], queryFn: () => get<{ members: MemberRow[] }>(`${path}/members`).then((r) => r.members) });
  const owner = can(ws, "manage");
  const save = async (email: string, role: Role, approver: boolean) => {
    try {
      await call("PUT", `${path}/members`, { email, role, approver });
      await qc.invalidateQueries({ queryKey: ["members", path] });
      return true;
    } catch (err) {
      showError(err);
      return false;
    }
  };
  const remove = async (m: MemberRow) => {
    try {
      await call("DELETE", `${path}/members/${m.userId}`);
      await qc.invalidateQueries({ queryKey: ["members", path] });
    } catch (err) {
      showError(err);
    }
  };

  return (
    <Section id="people" title="People" action={owner && <AddMember save={save} />}>
      {q.error && <Failed error={q.error} retry={() => q.refetch()} />}
      <ItemGroup aria-label="People" className="rounded-xl border bg-card">
        {(q.data ?? []).map((m, i) => (
          <div role="listitem" key={m.userId}>
          {i > 0 && <ItemSeparator />}
          <Item className="rounded-none">
            <ItemMedia>
              <Avatar className="size-9">
                <AvatarFallback className="bg-secondary text-xs font-medium">{(m.name || m.email).slice(0, 2).toUpperCase()}</AvatarFallback>
              </Avatar>
            </ItemMedia>
            <ItemContent className="min-w-0 basis-40">
              <ItemTitle>{m.name}</ItemTitle>
              <ItemDescription className="truncate">{m.email}</ItemDescription>
            </ItemContent>
            <ItemActions className="flex-wrap gap-3">
            <Select value={m.role} disabled={!owner} onValueChange={(r) => save(m.email, r as Role, m.approver)}>
              <SelectTrigger size="sm" className="w-36" aria-label={`Role of ${m.email}`}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(ROLES).map(([r, text]) => (
                  <SelectItem key={r} value={r}>
                    {text.split(":")[0]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={m.approver} disabled={!owner || !(m.role === "owner" || m.role === "marketer")} onCheckedChange={(on) => save(m.email, m.role, on === true)} />
              Approver
            </label>
            {owner && (
              <Confirm title={`Remove ${m.email} from ${ws.name}?`} action="Remove" onConfirm={() => void remove(m)}>
                <Button variant="ghost" size="sm">
                  Remove
                </Button>
              </Confirm>
            )}
            </ItemActions>
          </Item>
          </div>
        ))}
      </ItemGroup>
    </Section>
  );
}

function AddMember({ save }: { save: (email: string, role: Role, approver: boolean) => Promise<boolean> }) {
  const { me } = useWorkspace();
  const [open, setOpen] = useAsked("add");
  const [role, setRole] = useState<Role>("marketer");
  const [made, setMade] = useState<{ email: string; password: string; added: boolean }>();
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const email = String(f.get("email")).trim();
    const name = String(f.get("name") ?? "").trim();
    const create = me.instanceAdmin && name !== "";
    // An instance admin makes the account first when there is none. Its password is shown once.
    let password: string | undefined;
    if (create) {
      try {
        password = (await call<{ password: string }>("POST", "/users", { email, name })).password;
      } catch (err) {
        return showError(err);
      }
    }
    const added = await save(email, role, f.get("approver") === "on");
    // The account exists now, so its password is shown even when adding it here failed.
    if (password) setMade({ email, password, added });
    else if (added) setOpen(false);
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setMade(undefined);
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline">Add person</Button>
      </DialogTrigger>
      <DialogContent>
        {made ? (
          <div className="grid gap-4">
            <DialogHeader>
              <DialogTitle>{made.added ? `${made.email} can sign in` : `${made.email} has an account but is not in this workspace`}</DialogTitle>
              {!made.added && <DialogDescription>Add them again with the name left empty.</DialogDescription>}
            </DialogHeader>
            <Shown title="One-time password" value={made.password} note="Shown this once. Send it to them privately. They change it under Change password after signing in." />
          </div>
        ) : (
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>Add a person</DialogTitle>
            <DialogDescription>
              {me.instanceAdmin ? "Give a name to make a new account. Leave it empty to add someone who already has one." : "They need an Olanva account first. An instance admin makes accounts."}
            </DialogDescription>
          </DialogHeader>
          <TextField label="Email" name="email" type="email" required />
          {me.instanceAdmin && <TextField label="Name for a new account" name="name" maxLength={100} />}
          <UiField>
            <FieldLabel htmlFor="member-role">Role</FieldLabel>
            <Select value={role} onValueChange={(r) => setRole(r as Role)}>
              <SelectTrigger id="member-role" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(ROLES).map(([r, text]) => (
                  <SelectItem key={r} value={r}>
                    {text}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </UiField>
          {(role === "owner" || role === "marketer") && (
            <UiField orientation="horizontal">
              <Checkbox id="member-approver" name="approver" />
              <FieldLabel htmlFor="member-approver" className="font-normal">
                Can approve other people&apos;s changes
              </FieldLabel>
            </UiField>
          )}
          <DialogFooter>
            <Button type="submit">Add person</Button>
          </DialogFooter>
        </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

function Shown({ title, value, note }: { title: string; value: string; note: string }) {
  return (
    <UiField>
      <FieldLabel>{title}</FieldLabel>
      <InputGroup>
        <InputGroupInput readOnly value={value} aria-label={title} onFocus={(e) => e.currentTarget.select()} className="font-mono text-xs" />
        <InputGroupAddon align="inline-end">
          <CopyButton value={value} label={`Copy the ${title.toLowerCase()}`} />
        </InputGroupAddon>
      </InputGroup>
      <FieldDescription>{note}</FieldDescription>
    </UiField>
  );
}

function Keys() {
  const { path } = useWorkspace();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["keys", path], queryFn: () => get<{ keys: ApiKey[] }>(`${path}/keys`).then((r) => r.keys) });
  const [made, setMade] = useState<string>();

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    try {
      const r = await call<{ key: string }>("POST", `${path}/keys`, { name: new FormData(form).get("name") });
      setMade(r.key);
      form.reset();
      await qc.invalidateQueries({ queryKey: ["keys", path] });
    } catch (err) {
      showError(err);
    }
  }
  async function revoke(k: ApiKey) {
    await call("DELETE", `${path}/keys/${k.id}`).catch(showError);
    await qc.invalidateQueries({ queryKey: ["keys", path] });
  }

  return (
    <Section id="keys" title="Your API keys" lede="For the olanva command line. A key acts as you, with your role here.">
      {made && (
        <div className="mb-6 max-w-xl">
          <Shown title="New key" value={made} note="Shown this once. Set it as OLANVA_API_KEY." />
        </div>
      )}
      <form onSubmit={submit} className="mb-4 flex max-w-xl gap-2">
        <Input name="name" required maxLength={100} placeholder="Key name, such as laptop" aria-label="Key name" className="bg-card" />
        <Button type="submit" variant="outline">
          Create key
        </Button>
      </form>
      {q.error && <Failed error={q.error} retry={() => q.refetch()} />}
      {q.data && q.data.length > 0 && (
        <ItemGroup aria-label="API keys" className="rounded-xl border bg-card">
          {q.data.map((k, i) => (
            <div role="listitem" key={k.id}>
              {i > 0 && <ItemSeparator />}
              <Item className="rounded-none">
                <ItemMedia variant="icon" className="size-9 rounded-lg text-muted-foreground">
                  <KeyRound />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{k.name}</ItemTitle>
                  <ItemDescription>
                    Ends in <span className="font-mono">{k.last4}</span>. Last used {ago(k.lastUsedAt)}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <Confirm title={`Revoke ${k.name}?`} description="Anything using it stops working." action="Revoke" onConfirm={() => void revoke(k)}>
                    <Button variant="ghost" size="sm">
                      Revoke
                    </Button>
                  </Confirm>
                </ItemActions>
              </Item>
            </div>
          ))}
        </ItemGroup>
      )}
    </Section>
  );
}
