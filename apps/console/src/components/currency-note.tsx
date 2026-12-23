import type { ReactNode } from "react";
import { Link } from "react-router";
import { Coins, TriangleAlert } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { call } from "@/lib/api";
import { plural } from "@/lib/format";
import { money, type Performance } from "@/lib/insights";
import { currencyWords } from "@/lib/money";
import { can, showError, useWorkspace } from "@/lib/workspace";

const list = (xs: string[]) => new Intl.ListFormat("en").format(xs);

// B265: what a total in one currency leaves unsaid. The currency nobody chose, sales with no
// exchange rate, and those that never said what they were in.
export function CurrencyNote({ p }: { p: Performance }) {
  const { ws, path } = useWorkspace();
  const qc = useQueryClient();
  const owner = can(ws, "manage");
  if (!p.currency) return null;
  const thing = p.kind === "leads" ? "sale" : "order";
  const lost = p.paid.filter((x) => x.value === null);
  const ads = p.spend?.left ?? [];
  const settle = async () => {
    try {
      await call("PUT", `${path}/settings`, { currency: p.currency });
      await qc.invalidateQueries();
    } catch (err) {
      showError(err);
    }
  };
  return (
    <div className="mb-6 grid gap-3 empty:hidden print:hidden">
      {!p.chosen && (
        <Note icon={<Coins className="size-5 shrink-0 text-draft" aria-hidden />}>
          <p className="min-w-0 flex-1 basis-72">
            <span className="font-semibold">Do you report in {currencyWords(p.currency)}?</span>{" "}
            <span className="text-muted-foreground">Nobody has said, so this uses what most {thing}s are paid in.</span>
          </p>
          {owner && (
            <span className="flex gap-2">
              <Button size="sm" onClick={() => void settle()}>
                Yes, use {p.currency}
              </Button>
              <Button asChild size="sm" variant="outline">
                <Link to="../settings?tab=money" relative="path">
                  Choose another
                </Link>
              </Button>
            </span>
          )}
        </Note>
      )}
      {(lost.length > 0 || ads.length > 0) && (
        <Note
          icon={<TriangleAlert className="size-5 shrink-0 text-caution" aria-hidden />}
          tone="border-caution/40 bg-caution-soft"
        >
          <p className="min-w-0 flex-1 basis-72">
            <span className="font-semibold">
              {[
                ...(lost.length
                  ? [
                      `${list(lost.map((x) => `${plural(x.orders, thing)} worth ${money(x.amount, x.currency)}`))} ${lost.length === 1 && lost[0]!.orders === 1 ? "isn't" : "aren't"} in your sales`,
                    ]
                  : []),
                ...(ads.length
                  ? [`${list(ads.map((x) => money(x.amount, x.currency)))} of ad spend isn't counted`]
                  : []),
              ].join(", and ")}
              .
            </span>{" "}
            <span className="text-muted-foreground">
              There is no exchange rate for {list([...new Set([...lost, ...ads].map((x) => x.currency))])}.
            </span>
          </p>
          {owner && (
            <Button asChild size="sm" variant="outline" className="bg-card">
              <Link to="../settings?tab=money" relative="path">
                Set a rate
              </Link>
            </Button>
          )}
        </Note>
      )}
      {p.bare > 0 && (
        <Note
          icon={<TriangleAlert className="size-5 shrink-0 text-caution" aria-hidden />}
          tone="border-caution/40 bg-caution-soft"
        >
          <p className="min-w-0 flex-1 basis-72">
            <span className="font-semibold">{plural(p.bare, thing)} came with no currency.</span>{" "}
            <span className="text-muted-foreground">
              Ad tools such as Meta refuse a sale without one. Say what your site charges in, or have your developer
              send it.
            </span>
          </p>
          <Button asChild size="sm" variant="outline" className="bg-card">
            <Link to="../settings?tab=money" relative="path">
              Fix it
            </Link>
          </Button>
        </Note>
      )}
    </div>
  );
}

function Note({ icon, tone = "bg-card", children }: { icon: ReactNode; tone?: string; children: ReactNode }) {
  return (
    <div className={`flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border px-5 py-3.5 ${tone}`}>
      {icon}
      {children}
    </div>
  );
}
