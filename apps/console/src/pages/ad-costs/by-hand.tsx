import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { Link } from "react-router";
import { toast } from "sonner";
import { CurrencyPicker } from "@/components/currency-picker";
import { Button } from "@/components/ui/button";
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { call } from "@/lib/api";
import { useMoney } from "@/lib/money";
import { showError, useWorkspace } from "@/lib/workspace";
import { Period } from "@/pages/ad-costs/period";
import { local } from "@/pages/ad-costs/shared";

export function ByHand({ close }: { close: () => void }) {
  const { path } = useWorkspace();
  const qc = useQueryClient();
  const usual = useMoney().data?.currency ?? "USD";
  const [campaign, setCampaign] = useState("");
  const [amount, setAmount] = useState("");
  const [currency, setCurrency] = useState<string>();
  const [period, setPeriod] = useState(() => ({ from: local(Date.now()), to: local(Date.now() + 6 * 86_400_000) }));
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  async function save(e: FormEvent) {
    e.preventDefault();
    if (!campaign.trim()) return setProblem("Give it a name.");
    if (!/\d/.test(amount)) return setProblem("Add what it cost.");
    if (!period.from || !period.to || period.from > period.to)
      return setProblem("Pick a first day and a last day after it.");
    setBusy(true);
    try {
      await call("POST", `${path}/spend/one`, {
        platform: "other",
        campaign,
        amount,
        currency: currency ?? usual,
        period,
      });
      toast.success(`Saved what ${campaign.trim()} cost`);
      void qc.invalidateQueries({ queryKey: ["ad-costs", path] });
      void qc.invalidateQueries({ queryKey: ["performance"] });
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
        <DialogTitle className="text-xl">Write a cost down</DialogTitle>
        <DialogDescription>Shared evenly over the days it was for.</DialogDescription>
      </DialogHeader>
      <Field>
        <FieldLabel htmlFor="name">What was it for?</FieldLabel>
        <Input
          id="name"
          value={campaign}
          onChange={(e) => setCampaign(e.target.value)}
          placeholder="anna-podcast"
          autoComplete="off"
        />
        <FieldDescription>
          Use the campaign name on its{" "}
          <Link to="../links" relative="path">
            link or QR code
          </Link>
          , and the sales it brings show beside it.
        </FieldDescription>
      </Field>
      <Field>
        <FieldLabel htmlFor="cost">What did it cost?</FieldLabel>
        <div className="flex gap-2">
          <Input
            id="cost"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            inputMode="decimal"
            placeholder="500.00"
          />
          <CurrencyPicker short label="Currency" value={currency ?? usual} onChange={(x) => x && setCurrency(x)} />
        </div>
      </Field>
      <Period value={period} onChange={setPeriod} />
      {problem && <FieldError>{problem}</FieldError>}
      <DialogFooter>
        <Button type="submit" disabled={busy}>
          Save the cost
        </Button>
      </DialogFooter>
    </form>
  );
}
