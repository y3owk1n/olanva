import { useNavigate, Navigate, NavLink, Outlet, useParams } from "react-router";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ApiFailure } from "@/lib/api";
import { Failed, useMe, useWorkspaces, WorkspaceProvider } from "@/lib/workspace";
import { Account } from "./account";
import { Wordmark } from "./brand";
import { DraftBar } from "./draft-bar";

const NAV = [
  { to: "", label: "Home", end: true },
  { to: "events", label: "Events" },
  { to: "destinations", label: "Destinations" },
  { to: "plan", label: "Tracking plan" },
  { to: "codeless", label: "Codeless events" },
  { to: "audiences", label: "Audiences" },
  { to: "consent", label: "Consent" },
  { to: "health", label: "Health" },
  { to: "history", label: "History" },
  { to: "privacy", label: "Privacy", roles: ["owner", "privacy"] },
  { to: "settings", label: "Settings" },
];

export function Shell() {
  const { ws: id } = useParams();
  const me = useMe();
  const list = useWorkspaces();
  const navigate = useNavigate();

  if (me.error instanceof ApiFailure && me.error.status === 401) return <Navigate to="/sign-in" replace />;
  const failed = me.error ?? list.error;
  if (failed)
    return (
      <main className="p-10">
        <Failed error={failed} retry={() => void Promise.all([me.refetch(), list.refetch()])} />
      </main>
    );
  if (!me.data || !list.data) return null;
  // B142: a workspace the user is not in is not shown, as if it did not exist.
  const ws = list.data.find((w) => w.id === id);
  if (!ws) return <Navigate to="/" replace />;

  return (
    <WorkspaceProvider value={{ me: me.data, ws, path: `/w/${ws.id}` }}>
      <div className="grid min-h-dvh md:grid-cols-[14rem_1fr]">
        <aside className="flex flex-col gap-6 border-b px-4 py-5 md:sticky md:top-0 md:h-dvh md:border-r md:border-b-0">
          <Wordmark className="px-2 text-xl" />
          <Select value={ws.id} onValueChange={(v) => navigate(v === "*" ? "/" : `/w/${v}`)}>
            <SelectTrigger aria-label="Workspace" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {list.data.map((w) => (
                <SelectItem key={w.id} value={w.id}>
                  {w.name}
                </SelectItem>
              ))}
              {me.data.instanceAdmin && <SelectItem value="*">All workspaces</SelectItem>}
            </SelectContent>
          </Select>
          <nav aria-label="Workspace" className="flex gap-1 overflow-x-auto md:flex-col">
            {NAV.filter((n) => !n.roles || n.roles.includes(ws.role)).map((n) => (
              <NavLink
                key={n.to}
                to={n.to}
                end={n.end ?? false}
                className={({ isActive }) =>
                  `rounded-md border-l-[3px] px-3 py-1.5 whitespace-nowrap transition-colors focus-visible:outline-2 ${isActive ? "border-foreground bg-secondary font-medium" : "border-transparent text-muted-foreground hover:text-foreground"}`
                }
              >
                {n.label}
              </NavLink>
            ))}
          </nav>
          <div className="px-2 md:mt-auto">
            <Account email={me.data.email} />
          </div>
        </aside>
        <div className="flex min-w-0 flex-col">
          <main className="mx-auto w-full max-w-6xl flex-1 px-6 pt-8 pb-28 md:px-10">
            <Outlet />
          </main>
          <DraftBar />
        </div>
      </div>
    </WorkspaceProvider>
  );
}

export function PageHeader({ title, lede, children }: { title: string; lede?: string; children?: React.ReactNode }) {
  return (
    <header className="mb-8 flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 className="text-3xl font-semibold tracking-tight">{title}</h1>
        {lede && <p className="mt-1.5 max-w-2xl text-muted-foreground">{lede}</p>}
      </div>
      {children && <div className="flex gap-2">{children}</div>}
    </header>
  );
}
