import { useState, type FormEvent } from "react";
import { Navigate } from "react-router";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, Ellipsis, Plus } from "lucide-react";
import { toast } from "sonner";
import { Bare } from "@/app/bare";
import { Confirm } from "@/components/confirm";
import { OneTime } from "@/components/one-time";
import { LogStream } from "@/components/log-stream";
import { RulesCard } from "@/components/rules";
import { TextField } from "@/components/text-field";
import { Badge } from "@/components/ui/badge";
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { call, get } from "@/lib/api";
import { ago, plural, when } from "@/lib/format";
import { Failed, showError, useMe } from "@/lib/workspace";

type Account = {
  id: string;
  email: string;
  name: string;
  admin: boolean;
  enabled: boolean;
  twoStep: boolean;
  password: boolean;
  company: boolean;
  lastSeenAt: string | null;
  sessions: number;
  workspaces: { id: string; name: string; role: string }[];
};
type Entry = {
  id: number;
  at: string;
  actor: string | null;
  action: string;
  target: string | null;
  ip: string | null;
  detail: Record<string, unknown> | null;
};

// B299, B300: who can use this Olanva, and what was done to it. For whoever runs it.
export function Accounts() {
  const me = useMe();
  if (!me.data) return null;
  if (!me.data.instanceAdmin) return <Navigate to="/" replace />;
  return (
    <Bare
      email={me.data.email}
      title="Accounts"
      lede="Who can sign in here, and what was changed."
      action={<AddAccount />}
    >
      <Tabs defaultValue="people">
        <TabsList className="mb-6">
          <TabsTrigger value="people">People</TabsTrigger>
          <TabsTrigger value="rules">Rules</TabsTrigger>
          <TabsTrigger value="log">Security log</TabsTrigger>
        </TabsList>
        <TabsContent value="people">
          <People me={me.data.email} />
        </TabsContent>
        <TabsContent value="rules">
          <p className="mb-4 max-w-[62ch] text-sm text-muted-foreground">
            Asked of every workspace. A group can ask for more of its own.
          </p>
          <RulesCard at="/rules" />
        </TabsContent>
        <TabsContent value="log">
          <Log />
        </TabsContent>
      </Tabs>
    </Bare>
  );
}

function People({ me }: { me: string }) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["accounts"],
    queryFn: () => get<{ accounts: Account[]; requireTwoStep: boolean }>("/accounts"),
  });
  const [fresh, setFresh] = useState<{ email: string; password: string }>();
  const [asking, setAsking] = useState<{ title: string; description: string; action: string; go: () => void }>();
  const act = async (fn: () => Promise<unknown>, done: string) => {
    try {
      await fn();
      toast.success(done);
    } catch (err) {
      showError(err);
    }
    await qc.invalidateQueries({ queryKey: ["accounts"] });
  };
  if (q.error) return <Failed error={q.error} retry={() => q.refetch()} />;
  if (!q.data) return null;
  const without = q.data.accounts.filter((a) => a.enabled && a.password && !a.twoStep).length;
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
      <div className="flex items-start justify-between gap-4 rounded-xl border bg-card px-5 py-4">
        <div>
          <Label htmlFor="require" className="text-base font-semibold">
            Ask everyone for a second step
          </Label>
          <p className="mt-1 text-sm text-muted-foreground">
            {q.data.requireTwoStep
              ? "Nobody gets past their password without a code from their phone."
              : "A code from their phone, after the password."}
            {without > 0 &&
              ` ${plural(without, "person", "people")} ${without === 1 ? "hasn't" : "haven't"} set it up${q.data.requireTwoStep ? " yet, and will be asked to next time" : ""}.`}
          </p>
        </div>
        <Switch
          id="require"
          checked={q.data.requireTwoStep}
          onCheckedChange={(on) =>
            void act(
              () => call("PUT", "/accounts/require-two-step", { on }),
              on ? "Everyone is asked for a second step" : "The second step is up to each person",
            )
          }
        />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          {plural(q.data.accounts.length, "person", "people")} can be given access here.
        </p>
        <Button asChild variant="outline">
          <a href="/api/v1/accounts/access.csv" download>
            <Download /> Who can open what
          </a>
        </Button>
      </div>
      <div className="overflow-x-auto rounded-xl border bg-card">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="pl-5">Person</TableHead>
              <TableHead>Workspaces</TableHead>
              <TableHead>Signs in with</TableHead>
              <TableHead>Last here</TableHead>
              <TableHead className="w-12 pr-3" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {q.data.accounts.map((a) => (
              <TableRow key={a.id} className={a.enabled ? "" : "text-muted-foreground"}>
                <TableCell className="pl-5">
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-1 font-medium">
                    {a.name}
                    {a.admin && <Badge variant="secondary">Admin</Badge>}
                    {!a.enabled && <Badge variant="outline">Turned off</Badge>}
                  </span>
                  <span className="text-sm text-muted-foreground">{a.email}</span>
                </TableCell>
                <TableCell className="max-w-56 whitespace-normal">
                  {a.workspaces.length ? (
                    a.workspaces.length > 2 ? (
                      plural(a.workspaces.length, "workspace")
                    ) : (
                      a.workspaces.map((w) => w.name).join(", ")
                    )
                  ) : (
                    <span className="text-muted-foreground">None</span>
                  )}
                </TableCell>
                <TableCell>
                  {[a.password && (a.twoStep ? "Password and a code" : "Password"), a.company && "Company account"]
                    .filter(Boolean)
                    .join(", ") || "Not yet"}
                </TableCell>
                <TableCell>
                  {a.lastSeenAt ? ago(a.lastSeenAt) : <span className="text-muted-foreground">Never</span>}
                </TableCell>
                <TableCell className="pr-3">
                  {a.email !== me && (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="icon" aria-label={`Change ${a.email}`}>
                          <Ellipsis />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="min-w-52">
                        <DropdownMenuItem
                          onSelect={() =>
                            setAsking({
                              title: a.admin ? `Make ${a.email} not an admin?` : `Make ${a.email} an admin?`,
                              description: a.admin
                                ? "They keep their workspaces, and are signed out."
                                : "They can add people, install tools and open every setting of this Olanva.",
                              action: a.admin ? "Not an admin" : "Make an admin",
                              go: () =>
                                void act(() => call("PATCH", `/accounts/${a.id}`, { admin: !a.admin }), "Changed"),
                            })
                          }
                        >
                          {a.admin ? "Make not an admin" : "Make an admin"}
                        </DropdownMenuItem>
                        {a.sessions > 0 && (
                          <DropdownMenuItem
                            onSelect={() =>
                              void act(
                                () => call("POST", `/accounts/${a.id}/sign-out`),
                                `${a.email} is signed out everywhere`,
                              )
                            }
                          >
                            Sign out everywhere
                          </DropdownMenuItem>
                        )}
                        {a.password && (
                          <DropdownMenuItem
                            onSelect={() =>
                              setAsking({
                                title: `Reset how ${a.email} signs in?`,
                                description:
                                  "They get a new password from you, their second step is cleared, and they are signed out.",
                                action: "Reset",
                                go: () =>
                                  void call<{ email: string; password: string }>(
                                    "POST",
                                    `/accounts/${a.id}/reset`,
                                  ).then(
                                    (r) => (setFresh(r), qc.invalidateQueries({ queryKey: ["accounts"] })),
                                    showError,
                                  ),
                              })
                            }
                          >
                            Reset password
                          </DropdownMenuItem>
                        )}
                        <DropdownMenuSeparator />
                        {a.enabled ? (
                          <DropdownMenuItem
                            variant="destructive"
                            onSelect={() =>
                              setAsking({
                                title: `Turn off ${a.email}?`,
                                description:
                                  "They are signed out now, can't sign in, and their API keys stop working. You can turn them on again.",
                                action: "Turn off",
                                go: () =>
                                  void act(
                                    () => call("PATCH", `/accounts/${a.id}`, { enabled: false }),
                                    `${a.email} is turned off`,
                                  ),
                              })
                            }
                          >
                            Turn off
                          </DropdownMenuItem>
                        ) : (
                          <DropdownMenuItem
                            onSelect={() =>
                              void act(
                                () => call("PATCH", `/accounts/${a.id}`, { enabled: true }),
                                `${a.email} can sign in again`,
                              )
                            }
                          >
                            Turn on
                          </DropdownMenuItem>
                        )}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {asking && (
        <Confirm
          open
          onOpenChange={(o) => !o && setAsking(undefined)}
          title={asking.title}
          description={asking.description}
          action={asking.action}
          onConfirm={asking.go}
        />
      )}
      <Dialog open={!!fresh} onOpenChange={(o) => !o && setFresh(undefined)}>
        <DialogContent>{fresh && <OneTime {...fresh} />}</DialogContent>
      </Dialog>
    </div>
  );
}

function AddAccount() {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [made, setMade] = useState<{ email: string; password: string }>();
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    try {
      const r = await call<{ user: { email: string }; password: string }>("POST", "/users", {
        email: String(f.get("email")).trim(),
        name: String(f.get("name")).trim(),
      });
      setMade({ email: r.user.email, password: r.password });
      await qc.invalidateQueries({ queryKey: ["accounts"] });
    } catch (err) {
      showError(err);
    }
  }
  return (
    <Dialog open={open} onOpenChange={(o) => (setOpen(o), setMade(undefined))}>
      <DialogTrigger asChild>
        <Button>
          <Plus /> Add someone
        </Button>
      </DialogTrigger>
      <DialogContent>
        {made ? (
          <OneTime {...made} />
        ) : (
          <form onSubmit={submit} className="grid gap-4">
            <DialogHeader>
              <DialogTitle>Add someone</DialogTitle>
              <DialogDescription>Then a workspace&apos;s owner adds them there, under Settings.</DialogDescription>
            </DialogHeader>
            <TextField label="Name" name="name" required maxLength={100} autoFocus />
            <TextField label="Email" name="email" type="email" required />
            <DialogFooter>
              <Button type="submit">Add them</Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

const DID: Record<string, string> = {
  "sign-in": "signed in",
  "sign-in.failed": "A sign-in failed",
  "password.change": "changed their password",
  "password.wrong": "got their password or code wrong while signed in",
  "two-step.on": "turned on two-step sign-in",
  "two-step.off": "turned off two-step sign-in",
  "two-step.new-codes": "made new backup codes",
  "two-step.required": "asked everyone for a second step",
  "two-step.optional": "stopped asking everyone for a second step",
  "session.revoke-others": "signed out their other sessions",
  "account.add": "added",
  "account.admin": "made an admin of",
  "account.not-admin": "took admin from",
  "account.on": "turned on",
  "account.off": "turned off",
  "account.sign-out": "signed out",
  "account.reset": "reset the password of",
  "workspace.add": "made the workspace",
  "group.add": "made the group",
  "group.rename": "renamed a group to",
  "group.remove": "removed the group",
  "group.workspace": "put a workspace in",
  "group.no-workspace": "took a workspace out of",
  "group.person": "gave access to",
  "group.no-person": "took access from",
  "log.stream": "started sending the log to",
  "log.no-stream": "stopped sending the log to",
  "rules.set": "changed the rules of",
  "group.directory": "gave a directory group access to",
  "group.no-directory": "took a directory group's access from",
  "directory.too-many": "is in too many directory groups to read",
  "access.download": "downloaded who can open what",
  "plugin.add": "added the tool",
  "plugin.replace": "put in a new version of",
  "plugin.allow": "changed what it may do:",
  "plugin.on": "turned on the tool",
  "plugin.off": "turned off the tool",
  "plugin.remove": "removed the tool",
};

function Log() {
  const q = useInfiniteQuery({
    queryKey: ["security-log"],
    initialPageParam: "",
    queryFn: ({ pageParam }) =>
      get<{ entries: Entry[]; next: string | null }>(`/security-log${pageParam && `?before=${pageParam}`}`),
    getNextPageParam: (p) => p.next,
  });
  if (q.error) return <Failed error={q.error} retry={() => q.refetch()} />;
  const entries = q.data?.pages.flatMap((p) => p.entries) ?? [];
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">Changes inside a workspace are in its own History.</p>
        <Button asChild variant="outline">
          <a href="/api/v1/security-log.csv" download>
            <Download /> Download it all
          </a>
        </Button>
      </div>
      <LogStream />
      <ul aria-label="Security log" className="divide-y rounded-xl border bg-card">
        {entries.map((e) => (
          <li key={e.id} className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 px-5 py-3">
            <p className="min-w-0">
              {e.actor && <span className="font-medium">{e.actor} </span>}
              {DID[e.action] ?? e.action}
              {e.target && <span className="font-medium"> {e.target}</span>}
              {typeof e.detail?.["directory"] === "string" && `, ${e.detail["directory"]}`}
              {typeof e.detail?.["workspace"] === "string" && `, ${e.detail["workspace"]}`}
              {typeof e.detail?.["email"] === "string" && <> for {e.detail["email"]}</>}
              {e.detail?.["by"] === "company" && " through your company"}
              {typeof e.detail?.["version"] === "string" && ` ${e.detail["version"]}`}
            </p>
            <p className="text-sm text-muted-foreground">
              {when(e.at)}
              {e.ip && e.ip !== "unknown" && `, from ${e.ip}`}
            </p>
          </li>
        ))}
      </ul>
      {q.hasNextPage && (
        <Button
          variant="outline"
          className="justify-self-center"
          disabled={q.isFetchingNextPage}
          onClick={() => void q.fetchNextPage()}
        >
          Show earlier
        </Button>
      )}
    </div>
  );
}
