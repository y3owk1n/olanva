import { useState, type FormEvent } from "react";
import { Link, Navigate, useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronRight } from "lucide-react";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Item, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemSeparator, ItemTitle } from "@/components/ui/item";
import { Bare } from "@/app/bare";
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
    <Bare email={me.data.email} instanceAdmin={me.data.instanceAdmin} title="Workspaces" lede={list.data.length === 0 ? (me.data.instanceAdmin ? "Create the first one below." : "You are not in a workspace yet. Ask a workspace owner to add you.") : undefined}>
      {list.data.length > 0 && (
        <ItemGroup aria-label="Workspaces" className="rounded-xl border bg-card">
          {list.data.map((w, i) => (
            <div role="listitem" key={w.id}>
              {i > 0 && <ItemSeparator />}
              <Item asChild className="rounded-none hover:bg-accent/50">
                <Link to={`/w/${w.id}`}>
                  <ItemMedia>
                    <Avatar className="size-9 rounded-lg">
                      <AvatarFallback className="rounded-lg bg-primary text-sm font-semibold text-primary-foreground">{w.name.slice(0, 1).toUpperCase()}</AvatarFallback>
                    </Avatar>
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle className="text-base">{w.name}</ItemTitle>
                    <ItemDescription>{ROLE[w.role]}</ItemDescription>
                  </ItemContent>
                  <ChevronRight className="size-4 text-muted-foreground" aria-hidden />
                </Link>
              </Item>
            </div>
          ))}
        </ItemGroup>
      )}
      {me.data.instanceAdmin && (
        <form onSubmit={create} className="mt-8 grid gap-3 rounded-xl border bg-card p-5">
          <Field>
            <FieldLabel htmlFor="ws-name">New workspace</FieldLabel>
            <div className="flex flex-wrap gap-2">
              <Input id="ws-name" name="name" placeholder="The shop's name" required maxLength={100} className="min-w-0 flex-1 basis-56" />
              <Button type="submit" disabled={busy}>
                Create workspace
              </Button>
            </div>
            <FieldDescription>
              Add destinations and sources from npm for every workspace in{" "}
              <Link to="/plugins" className="underline underline-offset-4">
                Plugins
              </Link>
              .
            </FieldDescription>
          </Field>
        </form>
      )}
    </Bare>
  );
}
