import { uuidv7 } from "@olanva/ids";
import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { CurrencyPicker } from "@/components/currency-picker";
import { Button } from "@/components/ui/button";
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { call } from "@/lib/api";
import { showError, useWorkspace } from "@/lib/workspace";
import {
  type Done,
  PLACE,
  Permission,
  type Place,
  type Preview,
  Where,
  type Yes,
  basisOf,
  quoted,
  usePurposes,
  useUsual,
} from "@/pages/offline/told";

const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

export function ByHand({ close }: { close: () => void }) {
  const { path } = useWorkspace();
  const qc = useQueryClient();
  const usual = useUsual();
  const purposes = usePurposes();
  const [place, setPlace] = useState<Place>("phone");
  const [who, setWho] = useState("");
  const [amount, setAmount] = useState("");
  const [currency, setCurrency] = useState<string>();
  const [when, setWhen] = useState(today);
  const [yes, setYes] = useState<Yes>();
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);

  async function save(e: FormEvent) {
    e.preventDefault();
    const mail = who.includes("@");
    if (!who.trim()) return setProblem("Add their email or phone, so the sale can be tied to them.");
    if (!yes) return setProblem("Say whether your ad tools may learn of this person.");
    const at = new Date(when);
    if (Number.isNaN(at.getTime()) || at.getTime() > Date.now() + 60_000)
      return setProblem("Pick when it happened, not a time to come.");
    // One row of the same file import, with an id of its own so two alike both count.
    const csv = `id,who,amount,when\n${uuidv7()},${quoted(who.trim())},${quoted(amount.trim())},${at.toISOString()}\n`;
    const spec = {
      type: "track",
      event: usual.event,
      offline: place,
      currency: currency ?? usual.currency,
      columns: { id: "id", who: mail ? "email" : "phone", amount: "amount", when: "timestamp" },
      ...basisOf(yes, purposes),
    };
    setBusy(true);
    try {
      const { rows, blocked, match } = await call<Preview>("POST", `${path}/imports/preview`, { csv, spec });
      if (blocked) return setProblem(`${rows[0]!.issues[0]!.message}.`);
      await call<Done>("POST", `${path}/imports`, {
        csv,
        file: `Written down, ${PLACE[place]}`,
        spec,
        confirmed: true,
      });
      toast.success(
        match.clicked
          ? `Saved. They clicked a ${Object.keys(match.clicks)[0]} ad first.`
          : match.known
            ? "Saved. They visited your site before."
            : "Saved. They're new to you.",
      );
      void qc.invalidateQueries({ queryKey: ["offline", path] });
      close();
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={(e) => void save(e)} className="grid gap-6">
      <DialogHeader>
        <DialogTitle className="text-xl">Write one down</DialogTitle>
        <DialogDescription>A sale that happened off your site.</DialogDescription>
      </DialogHeader>
      <Where value={place} onChange={setPlace} />
      <Field>
        <FieldLabel htmlFor="who">Their email or phone</FieldLabel>
        <Input
          id="who"
          value={who}
          onChange={(e) => setWho(e.target.value)}
          placeholder="ann@example.com or +1 415 555 0123"
          autoComplete="off"
        />
      </Field>
      <div className="grid gap-6 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="amount">How much?</FieldLabel>
          <div className="flex gap-2">
            <Input
              id="amount"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              inputMode="decimal"
              placeholder="120.00"
            />
            <CurrencyPicker
              short
              label="Currency"
              value={currency ?? usual.currency}
              onChange={(c) => c && setCurrency(c)}
            />
          </div>
        </Field>
        <Field>
          <FieldLabel htmlFor="when">When?</FieldLabel>
          <Input id="when" type="datetime-local" value={when} max={today()} onChange={(e) => setWhen(e.target.value)} />
        </Field>
      </div>
      <Permission value={yes} onChange={setYes} />
      {problem && <FieldError>{problem}</FieldError>}
      <DialogFooter>
        <Button type="submit" disabled={busy}>
          Save the sale
        </Button>
      </DialogFooter>
    </form>
  );
}
