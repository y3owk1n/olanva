import { useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Globe, Pencil, Plug, Server } from "lucide-react";
import { toast } from "sonner";
import { CurrencyPicker } from "@/components/currency-picker";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { call } from "@/lib/api";
import { plural } from "@/lib/format";
import { currencyName, currencyWords, rate, useMoney, type Money } from "@/lib/money";
import { can, Failed, showError, useWorkspace } from "@/lib/workspace";
import { lost } from "@/lib/missing";

const ICON = { browser: Globe, server: Server, connector: Plug };

// B348
function Keep({
  now,
  disabled,
  save,
}: {
  now: number | null;
  disabled: boolean;
  save: (margin: number | null) => Promise<boolean>;
}) {
  const [text, setText] = useState(now === null ? "" : String(now));
  const n = text.trim() === "" ? null : Number(text);
  const ok = n === null || (n >= 1 && n <= 100);
  return (
    <form
      className="flex flex-wrap items-center gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (ok) void save(n);
      }}
    >
      <InputGroup className="w-32">
        <InputGroupInput
          aria-label="What you keep of each sale"
          type="number"
          min={1}
          max={100}
          step="any"
          value={text}
          disabled={disabled}
          onChange={(e) => setText(e.target.value)}
          placeholder="45"
        />
        <InputGroupAddon align="inline-end">%</InputGroupAddon>
      </InputGroup>
      {!disabled && n !== now && (
        <Button type="submit" disabled={!ok}>
          Save
        </Button>
      )}
      {n !== null && ok && (
        <p className="text-sm text-muted-foreground">
          An ad has to give back {(100 / n).toFixed(1)}x to pay for itself.
        </p>
      )}
    </form>
  );
}

// D39: the one currency reports are in, a rate for each other, and what a source charges in when
// its events don't say.
export function MoneySettings() {
  const { ws, path } = useWorkspace();
  const qc = useQueryClient();
  const q = useMoney();
  const [next, setNext] = useState<string>();
  const [editing, setEditing] = useState<Money["used"][number]>();
  const owner = can(ws, "manage");
  if (lost(q)) return <Failed error={q.error} retry={() => q.refetch()} />;
  if (!q.data) return <Skeleton className="h-96 max-w-3xl rounded-xl" />;
  const m = q.data;
  const save = async (fn: () => Promise<unknown>, said: string) => {
    try {
      await fn();
      await qc.invalidateQueries();
      toast.success(said);
      return true;
    } catch (err) {
      showError(err);
      return false;
    }
  };
  const silent = m.sources.filter((s) => s.silent && !s.currency);

  return (
    <div className="grid max-w-3xl grid-cols-[minmax(0,1fr)] gap-6">
      <section aria-labelledby="report" className="rounded-xl border bg-card p-5">
        <h2 id="report" className="text-lg font-semibold">
          What do you report in?
        </h2>
        <p className="mt-0.5 mb-4 max-w-[62ch] text-sm text-muted-foreground">
          Every total, chart and audience is in this one currency, whatever each customer paid in. It changes nothing
          you send to your tools.
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <CurrencyPicker
            label="What you report in"
            value={m.chosen ? m.currency : null}
            disabled={!owner}
            onChange={(c) =>
              c &&
              (m.chosen
                ? setNext(c)
                : void save(
                    () => call("PUT", `${path}/settings`, { currency: c }),
                    `You report in ${currencyWords(c)}`,
                  ))
            }
          />
          {!m.chosen && m.currency && (
            <p className="text-sm text-muted-foreground">
              Until you choose, {m.currency} is used, as it&apos;s what you&apos;re paid in most.
            </p>
          )}
        </div>
      </section>

      <section aria-labelledby="keep" className="rounded-xl border bg-card p-5">
        <h2 id="keep" className="text-lg font-semibold">
          What do you keep of each sale?
        </h2>
        <p className="mt-0.5 mb-4 max-w-[62ch] text-sm text-muted-foreground">
          Out of 100, what is left once the goods, shipping and card fees are paid, and before ads. Performance then
          shows what you made after ads, and which campaigns make money. An order that says its own cost counts by that.
          Client links never show it.
        </p>
        <Keep
          now={m.margin}
          disabled={!owner}
          save={(margin) =>
            save(
              () => call("PUT", `${path}/settings`, { margin }),
              margin === null ? "Profit is no longer shown" : `You keep ${margin}% of each sale`,
            )
          }
        />
      </section>

      <section aria-labelledby="sources-in" className="rounded-xl border bg-card p-5">
        <h2 id="sources-in" className="text-lg font-semibold">
          When an order doesn&apos;t say
        </h2>
        <p className="mt-0.5 mb-4 max-w-[62ch] text-sm text-muted-foreground">
          Your site or app should send the currency with each order, and that always counts. For those that come without
          one, say what each charges in. Ad tools such as Meta refuse a sale with no currency, so it&apos;s added on the
          way to them too.
        </p>
        <ul className="divide-y rounded-lg border" aria-label="What each source charges in">
          {m.sources.map((s) => {
            const Icon = ICON[s.type];
            return (
              <li key={s.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
                <Icon className="size-5 shrink-0 text-muted-foreground" aria-hidden />
                <p className="min-w-0 flex-1 basis-40">
                  <span className="font-medium">{s.name}</span>
                  {s.silent > 0 ? (
                    <span className={`block text-sm ${s.currency ? "text-muted-foreground" : "text-caution"}`}>
                      {plural(s.silent, "order")} came with no currency
                    </span>
                  ) : (
                    <span className="block text-sm text-muted-foreground">None came without one</span>
                  )}
                </p>
                <CurrencyPicker
                  label={`What ${s.name} charges in`}
                  value={s.currency}
                  none="Not said"
                  disabled={!owner}
                  className="sm:w-64"
                  onChange={(c) =>
                    void save(
                      () => call("PATCH", `${path}/sources/${s.id}`, { currency: c }),
                      c
                        ? `${s.name} charges in ${currencyWords(c)} when an order doesn't say`
                        : `Nothing is assumed for ${s.name}`,
                    )
                  }
                />
              </li>
            );
          })}
        </ul>
      </section>

      {m.used.length > 0 && m.currency && (
        <section aria-labelledby="others" className="rounded-xl border bg-card p-5">
          <h2 id="others" className="text-lg font-semibold">
            Other currencies
          </h2>
          <p className="mt-0.5 mb-4 max-w-[62ch] text-sm text-muted-foreground">
            Changed to {m.currency} at the last rate published before the day of each sale, so a total never moves once
            it&apos;s in. Rates are the European Central Bank&apos;s
            {m.ratesOf
              ? `, up to ${new Date(`${m.ratesOf}T12:00:00Z`).toLocaleDateString("en", { month: "long", day: "numeric" })}`
              : ", and none have come in yet"}
            . Your bank&apos;s will differ a little.
          </p>
          <Table aria-label="Exchange rates">
            <TableHeader>
              <TableRow>
                <TableHead>Currency</TableHead>
                <TableHead>One is worth now</TableHead>
                <TableHead>From</TableHead>
                <TableHead className="sr-only">Change</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {m.used.map((u) => (
                <TableRow key={u.currency}>
                  <TableCell>
                    <span className="font-medium">{u.currency}</span>{" "}
                    <span className="text-muted-foreground">
                      {currencyName(u.currency) !== u.currency && currencyName(u.currency)}
                    </span>
                    <span className="block text-xs text-muted-foreground">
                      {u.orders ? `${plural(u.orders, "order")} in 90 days` : u.ads ? "Ad spend" : "Nothing in 90 days"}
                    </span>
                  </TableCell>
                  <TableCell>
                    {u.now === null ? (
                      <span className="font-medium text-caution">No rate, so not counted</span>
                    ) : (
                      rate(u.now, m.currency!)
                    )}
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    {u.own.length ? "You" : u.bank !== null ? "The bank" : ""}
                  </TableCell>
                  <TableCell className="text-right">
                    {owner && (
                      <Button
                        variant={u.now === null ? "outline" : "ghost"}
                        size="sm"
                        aria-label={`Set a rate for ${u.currency}`}
                        onClick={() => setEditing(u)}
                      >
                        <Pencil aria-hidden /> {u.now === null ? "Set a rate" : "Change"}
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>
      )}

      <AlertDialog open={!!next} onOpenChange={(o) => !o && setNext(undefined)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Report in {next && currencyWords(next)}?</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="grid gap-2">
                <p>
                  Past sales are worked out again at the rate of their own day. What each customer paid stays as it is,
                  and so does all you send to your tools.
                </p>
                {silent.length > 0 && (
                  <p className="text-foreground">
                    First say what {silent.map((s) => s.name).join(" and ")} charges in, as some of its orders came with
                    no currency.
                  </p>
                )}
                {m.audiences.length > 0 && (
                  <p className="text-foreground">
                    The amounts in {m.audiences.join(", ")} have no currency of their own, so they would mean {next}.
                    Open and save {m.audiences.length === 1 ? "it" : "them"} first to keep {m.currency}.
                  </p>
                )}
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={silent.length > 0}
              onClick={() =>
                void save(
                  () => call("PUT", `${path}/settings`, { currency: next }),
                  `You report in ${currencyWords(next!)}`,
                )
              }
            >
              Report in {next}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <Dialog open={!!editing} onOpenChange={(o) => !o && setEditing(undefined)}>
        <DialogContent>
          {editing && (
            <SetRate
              key={editing.currency}
              u={editing}
              target={m.currency!}
              save={save}
              close={() => setEditing(undefined)}
            />
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function SetRate({
  u,
  target,
  save,
  close,
}: {
  u: Money["used"][number];
  target: string;
  save: (fn: () => Promise<unknown>, said: string) => Promise<boolean>;
  close: () => void;
}) {
  const { path } = useWorkspace();
  const [worth, setWorth] = useState(u.own.at(-1)?.in === target ? String(u.own.at(-1)!.worth) : "");
  const [from, setFrom] = useState<"today" | "always">("today");
  const [problem, setProblem] = useState("");
  const url = `${path}/money/rates/${encodeURIComponent(u.currency)}`;
  async function submit(e: FormEvent) {
    e.preventDefault();
    const n = Number(worth.trim().replace(",", "."));
    if (!(n > 0)) return setProblem(`Say how many ${target} one ${u.currency} is worth, such as 0.25.`);
    if (
      await save(
        () => call("PUT", url, { worth: n, always: from === "always" }),
        `1 ${u.currency} is ${rate(n, target)}`,
      )
    )
      close();
  }
  return (
    <form onSubmit={(e) => void submit(e)} className="grid gap-5">
      <DialogHeader>
        <DialogTitle>A rate for {currencyName(u.currency)}</DialogTitle>
        <DialogDescription>
          {u.bank === null
            ? "The central bank lists none for it."
            : `The central bank's is ${rate(u.bank, target)}. Yours is used in its place.`}
        </DialogDescription>
      </DialogHeader>
      <Field data-invalid={problem ? true : undefined}>
        <FieldLabel htmlFor="worth">What is one worth?</FieldLabel>
        <div className="flex items-center gap-2.5">
          <span className="shrink-0 font-medium">1 {u.currency}</span>
          <ArrowRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <Input
            id="worth"
            autoFocus
            inputMode="decimal"
            value={worth}
            onChange={(e) => setWorth(e.target.value)}
            className="w-40"
          />
          <span className="font-medium">{target}</span>
        </div>
        {problem && <FieldError>{problem}</FieldError>}
      </Field>
      {u.own.length > 0 && (
        <RadioGroup
          value={from}
          onValueChange={(v) => setFrom(v as typeof from)}
          aria-label="Which days it is for"
          className="gap-2.5"
        >
          <div className="flex items-center gap-2.5">
            <RadioGroupItem value="today" id="from-today" />
            <Label htmlFor="from-today" className="font-normal">
              From today on. Past days keep the rate they had
            </Label>
          </div>
          <div className="flex items-center gap-2.5">
            <RadioGroupItem value="always" id="from-always" />
            <Label htmlFor="from-always" className="font-normal">
              Past days too, which changes past totals
            </Label>
          </div>
        </RadioGroup>
      )}
      <DialogFooter>
        {u.own.length > 0 && (
          <Button
            type="button"
            variant="ghost"
            className="mr-auto text-muted-foreground"
            onClick={() =>
              void save(
                () => call("DELETE", url),
                u.bank === null ? `${u.currency} has no rate now` : `${u.currency} uses the bank's rate`,
              ).then((ok) => ok && close())
            }
          >
            {u.bank === null ? "Remove it" : "Use the bank's"}
          </Button>
        )}
        <Button type="submit">Save</Button>
      </DialogFooter>
    </form>
  );
}
