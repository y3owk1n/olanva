import { useQuery } from "@tanstack/react-query";
import { Database, Plus, Trash2 } from "lucide-react";
import { type FormEvent, useState } from "react";
import { Link } from "react-router";
import { Confirm } from "@/components/confirm";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemSeparator,
  ItemTitle,
} from "@/components/ui/item";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { type Config, type TraitQueryRun, get } from "@/lib/api";
import { ago, count } from "@/lib/format";
import { showError, useWorkspace } from "@/lib/workspace";
import { KEY, slug } from "@/pages/audiences/lines";
import { TabBar } from "@/pages/audiences/tab-bar";

const EVERY = { "1h": "hour", "6h": "6 hours", "1d": "day" } as const;

const MATCH: Record<string, string> = { email: "email", phone: "phone", user_id: "user id" };

// B113: traits read from a warehouse on a schedule.
export function TraitQueries({
  config,
  edit,
  change,
  warehouses,
}: {
  config: Config;
  edit: boolean;
  change: (fn: (c: Config) => void) => void;
  warehouses: string[];
}) {
  const { path } = useWorkspace();
  const runs = useQuery({
    queryKey: ["trait-queries", path],
    queryFn: () => get<{ queries: TraitQueryRun[] }>(`${path}/trait-queries`).then((r) => r.queries),
    refetchInterval: 60_000,
  });
  const queries = Object.entries(config.traitQueries ?? {});
  const [open, setOpen] = useState(false);
  const [warehouse, setWarehouse] = useState("");
  const [match, setMatch] = useState("email");
  const [every, setEvery] = useState<keyof typeof EVERY>("1d");
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const key = slug(String(f.get("name") ?? ""));
    const sql = String(f.get("sql") ?? "").trim();
    if (!KEY.test(key)) return showError(new Error("Give the query a name that starts with a letter"));
    if (!warehouse) return showError(new Error("Choose the warehouse to read"));
    change((c) => {
      c.traitQueries = { ...(c.traitQueries ?? {}), [key]: { warehouse, sql, match, every } };
    });
    setOpen(false);
  }
  const add =
    edit &&
    (warehouses.length === 0 ? (
      <Button variant="outline" asChild>
        <Link to="../destinations" relative="path">
          Add a warehouse first
        </Link>
      </Button>
    ) : (
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogTrigger asChild>
          <Button variant="outline">
            <Plus /> New query
          </Button>
        </DialogTrigger>
        <DialogContent className="sm:max-w-xl">
          <form onSubmit={submit} className="grid gap-6">
            <DialogHeader>
              <DialogTitle>New trait query</DialogTitle>
              <DialogDescription>
                The first column finds the person. Every other column becomes a trait.
              </DialogDescription>
            </DialogHeader>
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="query-name">Name</FieldLabel>
                <Input id="query-name" name="name" required placeholder="lifetime value" />
              </Field>
              <div className="grid gap-4 sm:grid-cols-3">
                <Field>
                  <FieldLabel>Warehouse</FieldLabel>
                  <Select value={warehouse} onValueChange={setWarehouse}>
                    <SelectTrigger aria-label="Warehouse" className="w-full">
                      <SelectValue placeholder="Choose" />
                    </SelectTrigger>
                    <SelectContent>
                      {warehouses.map((w) => (
                        <SelectItem key={w} value={w}>
                          {w}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
                <Field>
                  <FieldLabel>First column is</FieldLabel>
                  <Select value={match} onValueChange={setMatch}>
                    <SelectTrigger aria-label="First column is" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {Object.entries(MATCH).map(([k, v]) => (
                        <SelectItem key={k} value={k}>
                          {v === "email" ? "an email" : `a ${v}`}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
                <Field>
                  <FieldLabel>Runs every</FieldLabel>
                  <Select value={every} onValueChange={(v) => setEvery(v as typeof every)}>
                    <SelectTrigger aria-label="Every" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {Object.entries(EVERY).map(([k, v]) => (
                        <SelectItem key={k} value={k}>
                          {v}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
              </div>
              <Field>
                <FieldLabel htmlFor="query-sql">Query</FieldLabel>
                <Textarea
                  id="query-sql"
                  name="sql"
                  required
                  rows={5}
                  className="font-mono text-sm"
                  placeholder="select email, lifetime_value, tier from crm.customers"
                />
                <FieldDescription>Read only. It never adds people.</FieldDescription>
              </Field>
            </FieldGroup>
            <DialogFooter>
              <Button type="submit">Add to draft</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    ));
  return (
    <>
      <TabBar
        note="Traits read from your warehouse on a schedule, to build audiences on."
        action={queries.length > 0 && add}
      />
      {queries.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Database />
            </EmptyMedia>
            <EmptyTitle>No trait queries yet</EmptyTitle>
            <EmptyDescription>Bring in traits like lifetime value or tier from your warehouse.</EmptyDescription>
          </EmptyHeader>
          {add && <EmptyContent>{add}</EmptyContent>}
        </Empty>
      ) : (
        <ItemGroup aria-label="Trait queries" className="rounded-xl border bg-card">
          {queries.map(([key, q], i) => {
            const run = runs.data?.find((r) => r.key === key);
            return (
              <div role="listitem" key={key} className="min-w-0">
                {i > 0 && <ItemSeparator />}
                <Item className="flex-nowrap items-start rounded-none">
                  <ItemContent className="min-w-0">
                    <ItemTitle className="text-base">{key}</ItemTitle>
                    <ItemDescription>
                      From {q.warehouse}, by {MATCH[q.match] ?? q.match}, every{" "}
                      {EVERY[q.every as keyof typeof EVERY] ?? q.every}
                    </ItemDescription>
                    <pre
                      className="mt-1 w-full truncate rounded-md bg-muted/60 px-3 py-2 font-mono text-xs"
                      title={q.sql}
                    >
                      {q.sql}
                    </pre>
                    <p
                      className={`text-sm ${run?.lastError ? "text-fault" : "text-muted-foreground"}`}
                      role={run?.lastError ? "alert" : undefined}
                    >
                      {!run?.lastRunAt
                        ? "Not run yet."
                        : run.lastError
                          ? `Failed ${ago(run.lastRunAt)}: ${run.lastError}`
                          : `Ran ${ago(run.lastRunAt)}. ${count(run.rows ?? 0)} rows, ${count(run.matched ?? 0)} matched a person.`}
                    </p>
                  </ItemContent>
                  {edit && (
                    <ItemActions>
                      <Confirm
                        title={`Remove ${key}?`}
                        description="Its traits stop updating."
                        action="Remove"
                        onConfirm={() => change((c) => void delete c.traitQueries![key])}
                      >
                        <Button variant="ghost" size="icon" aria-label={`Remove ${key}`}>
                          <Trash2 />
                        </Button>
                      </Confirm>
                    </ItemActions>
                  )}
                </Item>
              </div>
            );
          })}
        </ItemGroup>
      )}
    </>
  );
}
