import { Outlet } from "react-router";
import { Wordmark } from "@/app/brand";
import { Account } from "@/app/account";
import { TurnOnTwoStep } from "@/components/two-step";
import { useMe } from "@/lib/workspace";

// B298: where everyone has a second step, someone without one adds theirs before anything else.
export function Gate() {
  const me = useMe();
  if (!me.data?.owesTwoStep) return <Outlet />;
  return (
    <main className="mx-auto grid min-h-dvh max-w-md content-center gap-9 px-6 py-12">
      <div className="flex items-center justify-between">
        <Wordmark className="text-2xl" />
        <Account email={me.data.email} compact />
      </div>
      <TurnOnTwoStep page onDone={() => undefined} />
    </main>
  );
}
