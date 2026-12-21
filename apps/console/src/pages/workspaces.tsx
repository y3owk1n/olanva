import { useState, type FormEvent } from "react";
import { Link, Navigate, useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Account } from "@/app/account";
import { Wordmark } from "@/app/brand";
import { ApiFailure, call, type Workspace } from "@/lib/api";
import { showError, useMe, useWorkspaces } from "@/lib/workspace";

const ROLE: Record<Workspace["role"], string> = { owner: "Owner", marketer: "Marketer", privacy: "Privacy", viewer: "Viewer" };

export function Workspaces() {
  const me = useMe();
  const list = useWorkspaces();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);

  if (me.error instanceof ApiFailure && me.error.status === 401) return <Navigate to="/sign-in" replace />;
  if (!me.data || !list.data) return null;
  if (list.data.length === 1 && !me.data.instanceAdmin) return <Navigate to={`/w/${list.data[0]!.id}`} replace />;

  async function create(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await call<{ workspace: { id: string } }>("POST", "/workspaces", { name: new FormData(e.currentTarget).get("name") });
      await qc.invalidateQueries({ queryKey: ["workspaces"] });
      navigate(`/w/${r.workspace.id}`);
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto max-w-xl px-6 py-16">
      <div className="flex items-start justify-between gap-6">
        <Wordmark className="text-2xl" />
        <Account email={me.data.email} />
      </div>
      <h1 className="mt-12 text-3xl font-semibold tracking-tight">Workspaces</h1>
      {list.data.length === 0 ? (
        <p className="mt-3 text-muted-foreground">You are not in a workspace yet. {me.data.instanceAdmin ? "Create the first one below." : "Ask a workspace owner to add you."}</p>
      ) : (
        <ul className="mt-6 divide-y border-y">
          {list.data.map((w) => (
            <li key={w.id}>
              <Link to={`/w/${w.id}`} className="flex items-baseline justify-between gap-4 py-4 hover:text-ring focus-visible:outline-2">
                <span className="text-lg font-medium">{w.name}</span>
                <span className="text-sm text-muted-foreground">{ROLE[w.role]}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {me.data.instanceAdmin && (
        <p className="mt-10 text-sm">
          <Link to="/plugins" className="underline underline-offset-4">
            Plugins
          </Link>{" "}
          <span className="text-muted-foreground">add destinations and sources from npm for every workspace.</span>
        </p>
      )}
      {me.data.instanceAdmin && (
        <form onSubmit={create} className="mt-6 flex gap-3">
          <Input name="name" placeholder="Workspace name, such as the shop's name" aria-label="Workspace name" required maxLength={100} />
          <Button type="submit" disabled={busy}>
            Create workspace
          </Button>
        </form>
      )}
    </main>
  );
}
