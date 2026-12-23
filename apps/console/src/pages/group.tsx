import { useState, type FormEvent } from "react";
import { Link, Navigate, useNavigate, useParams } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Building2, X } from "lucide-react";
import { toast } from "sonner";
import { Bare } from "@/app/bare";
import { AccessList, AddPerson, type Given } from "@/components/access-list";
import { DirectoryRules } from "@/components/directory-rules";
import { Confirm } from "@/components/confirm";
import { RulesCard } from "@/components/rules";
import { TextField } from "@/components/text-field";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { call, get, type Group } from "@/lib/api";
import { plural } from "@/lib/format";
import { Failed, showError, useMe } from "@/lib/workspace";

export const useGroups = () =>
  useQuery({
    queryKey: ["groups"],
    queryFn: () => get<{ groups: Group[]; company: string | null; loose?: { id: string; name: string }[] }>("/groups"),
  });

// B306: one group: what is in it, and who is in all of it.
export function GroupPage() {
  const { id } = useParams();
  const me = useMe();
  const q = useGroups();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const g = q.data?.groups.find((x) => x.id === id);
  if (!me.data) return null;
  if (q.error)
    return (
      <Bare email={me.data.email} title="Group">
        <Failed error={q.error} retry={() => q.refetch()} />
      </Bare>
    );
  if (!q.data) return null;
  if (!g) return <Navigate to="/" replace />;
  const admin = me.data.instanceAdmin;
  const at = `/groups/${g.id}`;
  const tell = async (fn: () => Promise<unknown>, done?: string) => {
    try {
      await fn();
      if (done) toast.success(done);
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["groups"] }),
        qc.invalidateQueries({ queryKey: ["workspaces"] }),
        qc.invalidateQueries({ queryKey: ["overview"] }),
      ]);
      return true;
    } catch (err) {
      showError(err);
      return false;
    }
  };
  const save = (p: Given) => tell(() => call("PUT", `${at}/people`, p));
  return (
    <Bare
      email={me.data.email}
      title={g.name}
      lede={`${plural(g.workspaces.length, "workspace")}. Whoever is in the group is in each of them.`}
      action={
        admin && (
          <div className="flex gap-2">
            <NameGroup
              title="Rename the group"
              action="Rename"
              name={g.name}
              save={(name) => tell(() => call("PATCH", at, { name }), "Renamed")}
            >
              <Button variant="outline">Rename</Button>
            </NameGroup>
            <Confirm
              title={`Remove the group ${g.name}?`}
              description="Its workspaces stay as they are. People who were in them only through the group lose access."
              action="Remove"
              onConfirm={() =>
                void tell(() => call("DELETE", at), "The group is gone").then((ok) => ok && navigate("/"))
              }
            >
              <Button variant="ghost">Remove</Button>
            </Confirm>
          </div>
        )
      }
    >
      <section aria-labelledby="in-it" className="mb-10">
        <h2 id="in-it" className="mb-3 text-lg font-semibold">
          Workspaces
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          {g.workspaces.map((w) => (
            <span
              key={w.id}
              className="inline-flex h-10 items-center gap-1 rounded-md border bg-card pl-3.5 pr-1.5 font-medium"
            >
              <Building2 className="mr-1.5 size-4 text-muted-foreground" aria-hidden /> {w.name}
              {admin && (
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-7 text-muted-foreground"
                  aria-label={`Take ${w.name} out`}
                  onClick={() => void tell(() => call("DELETE", `${at}/workspaces/${w.id}`))}
                >
                  <X />
                </Button>
              )}
            </span>
          ))}
          {admin && (q.data.loose?.length ?? 0) > 0 && (
            <Select value="" onValueChange={(w) => void tell(() => call("PUT", `${at}/workspaces/${w}`))}>
              <SelectTrigger aria-label="Put a workspace in" className="h-10 w-52 border-dashed">
                <SelectValue placeholder="Put a workspace in" />
              </SelectTrigger>
              <SelectContent>
                {q.data.loose!.map((w) => (
                  <SelectItem key={w.id} value={w.id}>
                    {w.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {!g.workspaces.length && !q.data.loose?.length && (
            <p className="text-sm text-muted-foreground">
              Every workspace is in another group. Take one out of there first.
            </p>
          )}
        </div>
      </section>
      <section aria-labelledby="who">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <h2 id="who" className="text-lg font-semibold">
            People
          </h2>
          <AddPerson
            place="this group"
            note="They get this role in every workspace of the group, and in ones added later."
            save={save}
          />
        </div>
        {g.people.length ? (
          <AccessList
            people={g.people}
            edit
            place={g.name}
            save={save}
            remove={(m) => void tell(() => call("DELETE", `${at}/people/${m.userId}`))}
          />
        ) : (
          <p className="rounded-xl border border-dashed px-5 py-8 text-center text-muted-foreground">
            Nobody yet. Add someone once, and they are in every workspace here.
          </p>
        )}
      </section>
      {q.data.company && (
        <DirectoryRules
          company={q.data.company}
          rules={g.directory}
          save={(b) => tell(() => call("PUT", `${at}/directory`, b))}
          remove={(name) => void tell(() => call("DELETE", `${at}/directory?${new URLSearchParams({ name })}`))}
        />
      )}
      {admin && (
        <section aria-labelledby="rules" className="mt-10">
          <h2 id="rules" className="mb-3 text-lg font-semibold">
            Rules
          </h2>
          <RulesCard at={`${at}/rules`} />
        </section>
      )}
      <p className="mt-8 text-sm text-muted-foreground">
        A role given inside a workspace wins there, except over the group&apos;s owners.{" "}
        <Link to="/" className="font-medium text-foreground underline underline-offset-4">
          All workspaces
        </Link>
      </p>
    </Bare>
  );
}

export function NameGroup({
  title,
  action,
  name,
  save,
  children,
}: {
  title: string;
  action: string;
  name?: string;
  save: (name: string) => Promise<boolean>;
  children: React.ReactElement;
}) {
  const [open, setOpen] = useState(false);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (await save(String(new FormData(e.currentTarget).get("name")).trim())) setOpen(false);
  }
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{children}</DialogTrigger>
      <DialogContent>
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
          </DialogHeader>
          <TextField
            label="Name"
            name="name"
            defaultValue={name}
            placeholder="A brand, a region or a client"
            required
            maxLength={100}
            autoFocus
          />
          <DialogFooter>
            <Button type="submit">{action}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
