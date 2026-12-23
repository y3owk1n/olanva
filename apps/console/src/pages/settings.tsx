import { BuyersPicker, KindPicker } from "@/components/kind-picker";
import { SetupSettings } from "@/components/setup";
import { MoneySettings } from "@/components/money-settings";
import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Navigate, useSearchParams } from "react-router";
import { KeyRound } from "lucide-react";
import { toast } from "sonner";
import { Confirm } from "@/components/confirm";
import { CopyButton } from "@/components/copy-button";
import { Button } from "@/components/ui/button";
import { FieldDescription, FieldGroup, Field as UiField, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemSeparator,
  ItemTitle,
} from "@/components/ui/item";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { PageHeader } from "@/app/shell";
import { call, get, type ApiKey, type MemberRow, type Workspace } from "@/lib/api";
import { ago } from "@/lib/format";
import { can, Failed, showError, useWorkspace } from "@/lib/workspace";
import { atLeast } from "@/components/rules";
import { TextField } from "@/components/text-field";
import { AskAssistant } from "@/components/ask-assistant";
import { AccessList, AddPerson, type Given } from "@/components/access-list";

export function Settings() {
  const [params, setParams] = useSearchParams();
  if (params.get("tab") === "sources") return <Navigate to="../sources" relative="path" replace />;
  return (
    <>
      <PageHeader title="Settings" />
      <Tabs value={params.get("tab") ?? "general"} onValueChange={(t) => setParams(t === "general" ? {} : { tab: t })}>
        <TabsList className="mb-6 max-w-full justify-start overflow-x-auto">
          <TabsTrigger value="general">General</TabsTrigger>
          <TabsTrigger value="money">Money</TabsTrigger>
          <TabsTrigger value="people">People</TabsTrigger>
          <TabsTrigger value="assistant">AI assistant</TabsTrigger>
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
        <TabsContent value="assistant">
          <AskAssistant />
        </TabsContent>
        <TabsContent value="keys">
          <Keys />
        </TabsContent>
      </Tabs>
    </>
  );
}

export function Section({
  id,
  title,
  lede,
  action,
  children,
}: {
  id: string;
  title: string;
  lede?: string | undefined;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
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
  async function set(change: Partial<Pick<Workspace, "name" | "kind" | "buyers" | "approvals">>) {
    try {
      await call("PUT", `/w/${ws.id}/settings`, change);
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["workspaces"] }),
        qc.invalidateQueries({ queryKey: ["draft"] }),
        qc.invalidateQueries({ queryKey: ["checklist"] }),
      ]);
      toast.success("Saved");
    } catch (err) {
      showError(err);
    }
  }
  return (
    <Section id="ws" title="Workspace" lede={owner ? undefined : "Only an owner changes these."}>
      <FieldGroup className="max-w-xl rounded-xl border bg-card p-5">
        <form
          key={ws.name}
          className="flex items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void set({ name: String(new FormData(e.currentTarget).get("name")).trim() });
          }}
        >
          <TextField label="Name" name="name" defaultValue={ws.name} disabled={!owner} required maxLength={100} />
          {owner && (
            <Button type="submit" variant="outline">
              Rename
            </Button>
          )}
        </form>
        <UiField>
          <KindPicker kind={ws.kind} disabled={!owner} onChange={(kind) => set({ kind })} />
        </UiField>
        <UiField>
          <BuyersPicker buyers={ws.buyers} disabled={!owner} onChange={(buyers) => set({ buyers })} />
        </UiField>
        <UiField>
          <FieldLabel htmlFor="approvals">Approval before publishing</FieldLabel>
          <Select
            value={atLeast(ws.rules.approvals)(ws.approvals) ? ws.approvals : ws.rules.approvals}
            disabled={!owner || ws.rules.approvals === "all"}
            onValueChange={(v) => set({ approvals: v as Workspace["approvals"] })}
          >
            <SelectTrigger id="approvals">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {ws.rules.approvals === "off" && <SelectItem value="off">Not needed</SelectItem>}
              {ws.rules.approvals !== "all" && (
                <SelectItem value="protected">For ad platforms, conversion events and consent</SelectItem>
              )}
              <SelectItem value="all">For every change</SelectItem>
            </SelectContent>
          </Select>
          <FieldDescription>
            Someone other than the author approves.
            {ws.rules.approvals !== "off" && " Your company asks for this at the least."}
          </FieldDescription>
        </UiField>
      </FieldGroup>
    </Section>
  );
}

function Members() {
  const { ws, path } = useWorkspace();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["members", path],
    queryFn: () => get<{ members: MemberRow[] }>(`${path}/members`).then((r) => r.members),
  });
  const owner = can(ws, "manage");
  const tell = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["members", path] }),
        qc.invalidateQueries({ queryKey: ["workspaces"] }),
      ]);
      return true;
    } catch (err) {
      showError(err);
      return false;
    }
  };
  const save = (g: Given) => tell(() => call("PUT", `${path}/members`, g));
  return (
    <Section id="people" title="People" action={owner && <AddPerson place="this workspace" save={save} />}>
      {q.error && <Failed error={q.error} retry={() => q.refetch()} />}
      <AccessList
        people={q.data ?? []}
        edit={owner}
        place={ws.name}
        save={save}
        remove={(m) => void tell(() => call("DELETE", `${path}/members/${m.userId}`))}
      />
    </Section>
  );
}

export function Shown({ title, value, note }: { title: string; value: string; note: string }) {
  return (
    <UiField>
      <FieldLabel>{title}</FieldLabel>
      <InputGroup>
        <InputGroupInput
          readOnly
          value={value}
          aria-label={title}
          onFocus={(e) => e.currentTarget.select()}
          className="font-mono text-xs"
        />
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
  const q = useQuery({
    queryKey: ["keys", path],
    queryFn: () => get<{ keys: ApiKey[] }>(`${path}/keys`).then((r) => r.keys),
  });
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
    <Section
      id="keys"
      title="Your API keys"
      lede="For the olanva command line. A key acts as you, with your role here."
    >
      {made && (
        <div className="mb-6 max-w-xl">
          <Shown title="New key" value={made} note="Shown this once. Set it as OLANVA_API_KEY." />
        </div>
      )}
      <form onSubmit={submit} className="mb-4 flex max-w-xl gap-2">
        <Input
          name="name"
          required
          maxLength={100}
          placeholder="Key name, such as laptop"
          aria-label="Key name"
          className="bg-card"
        />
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
                    {k.reports && ". Reads the reports only"}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <Confirm
                    title={`Revoke ${k.name}?`}
                    description="Anything using it stops working."
                    action="Revoke"
                    onConfirm={() => void revoke(k)}
                  >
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
