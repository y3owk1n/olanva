import type { LucideIcon } from "lucide-react";
import { Activity, Building2, Cable, ChartLine, Check, ChevronsUpDown, Fingerprint, HeartPulse, History, House, Link2, ListChecks, Send, Settings, ShieldCheck, Split, Store, UserRound, Users, Waypoints } from "lucide-react";
import { Navigate, NavLink, Outlet, useMatch, useNavigate, useParams, useResolvedPath } from "react-router";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
  useSidebar,
} from "@/components/ui/sidebar";
import { ApiFailure, type Workspace } from "@/lib/api";
import { Failed, useMe, useWorkspaces, WorkspaceProvider } from "@/lib/workspace";
import { Account } from "./account";
import { Wordmark } from "./brand";
import { DraftBar } from "./draft-bar";

type Item = { to: string; label: string; icon: LucideIcon; end?: boolean; roles?: Workspace["role"][]; kind?: Workspace["kind"] };

// By how often a marketer comes for it: the numbers, then acting on them, then what is set up once.
const NAV: { label?: string; items: Item[] }[] = [
  { items: [{ to: "", label: "Home", icon: House, end: true }] },
  {
    label: "See how it's going",
    items: [
      { to: "performance", label: "Performance", icon: ChartLine },
      { to: "journeys", label: "Journeys", icon: Waypoints },
      { to: "companies", label: "Companies", icon: Building2, kind: "leads" },
      { to: "events", label: "Live events", icon: Activity },
      { to: "health", label: "Health", icon: HeartPulse },
      { to: "profiles", label: "Profiles", icon: UserRound },
    ],
  },
  {
    label: "Send it on",
    items: [
      { to: "flow", label: "What goes where", icon: Split },
      { to: "destinations", label: "Destinations", icon: Send },
      { to: "audiences", label: "Audiences", icon: Users },
    ],
  },
  {
    label: "What's tracked",
    items: [
      { to: "tracking", label: "Tracking", icon: ListChecks },
      { to: "links", label: "Campaign links", icon: Link2 },
      { to: "offline", label: "Offline sales", icon: Store },
      { to: "sources", label: "Sources", icon: Cable },
      { to: "consent", label: "Consent", icon: ShieldCheck },
    ],
  },
  {
    label: "Workspace",
    items: [
      { to: "history", label: "History", icon: History },
      { to: "privacy", label: "Privacy", icon: Fingerprint, roles: ["owner", "privacy"] },
      { to: "settings", label: "Settings", icon: Settings },
    ],
  },
];

const ROLE: Record<Workspace["role"], string> = { owner: "Owner", marketer: "Marketer", privacy: "Privacy", viewer: "Viewer" };

export function Shell() {
  const { ws: id } = useParams();
  const me = useMe();
  const list = useWorkspaces();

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
      <SidebarProvider>
        <Sidebar>
          <SidebarHeader className="gap-3 px-3 pt-4">
            <Wordmark className="px-2 text-xl" />
            <WorkspaceSwitcher current={ws} all={list.data} admin={me.data.instanceAdmin} />
          </SidebarHeader>
          <SidebarContent>
            <nav aria-label="Workspace">
              {NAV.map((g, i) => {
                const items = g.items.filter((n) => (!n.roles || n.roles.includes(ws.role)) && (!n.kind || n.kind === ws.kind || ws.kind === "both"));
                if (!items.length) return null;
                return (
                  <SidebarGroup key={g.label ?? i} className="py-1">
                    {g.label && <SidebarGroupLabel className="h-7">{g.label}</SidebarGroupLabel>}
                    <SidebarGroupContent>
                      <SidebarMenu>
                        {items.map((n) => (
                          <NavItem key={n.to} item={n} />
                        ))}
                      </SidebarMenu>
                    </SidebarGroupContent>
                  </SidebarGroup>
                );
              })}
            </nav>
          </SidebarContent>
          <SidebarFooter className="px-3 pb-4">
            <Account email={me.data.email} />
          </SidebarFooter>
        </Sidebar>
        <SidebarInset className="min-w-0">
          <header className="sticky top-0 z-30 flex items-center gap-3 border-b bg-background/95 px-4 py-2.5 backdrop-blur md:hidden">
            <SidebarTrigger aria-label="Open menu" />
            <Wordmark className="text-lg" />
            <span className="ml-auto truncate text-sm text-muted-foreground">{ws.name}</span>
          </header>
          <main className="mx-auto w-full max-w-6xl min-w-0 flex-1 px-4 pt-6 pb-28 sm:px-6 md:px-10 md:pt-10">
            <Outlet />
          </main>
          <DraftBar />
        </SidebarInset>
      </SidebarProvider>
    </WorkspaceProvider>
  );
}

function NavItem({ item }: { item: Item }) {
  const { setOpenMobile } = useSidebar();
  const active = !!useMatch({ path: useResolvedPath(item.to).pathname, end: item.end ?? false });
  return (
    <SidebarMenuItem>
      <SidebarMenuButton asChild isActive={active} className="h-8 gap-2.5 text-[15px] data-[active=true]:font-medium">
        <NavLink to={item.to} end={item.end ?? false} onClick={() => setOpenMobile(false)}>
          <item.icon className={active ? "text-foreground" : "text-muted-foreground"} />
          <span>{item.label}</span>
        </NavLink>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

function WorkspaceSwitcher({ current, all, admin }: { current: Workspace; all: Workspace[]; admin: boolean }) {
  const navigate = useNavigate();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className="flex w-full items-center gap-2.5 rounded-md border bg-card px-2.5 py-2 text-left shadow-xs outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50" aria-label="Workspace">
        <span className="grid size-8 shrink-0 place-items-center rounded-md bg-primary text-sm font-semibold text-primary-foreground">{current.name.slice(0, 1).toUpperCase()}</span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">{current.name}</span>
          <span className="block text-xs text-muted-foreground">{ROLE[current.role]}</span>
        </span>
        <ChevronsUpDown className="size-4 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-(--radix-dropdown-menu-trigger-width) min-w-56">
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Workspaces</DropdownMenuLabel>
        {all.map((w) => (
          <DropdownMenuItem key={w.id} onSelect={() => navigate(`/w/${w.id}`)}>
            <span className="grid size-6 place-items-center rounded bg-secondary text-xs font-semibold">{w.name.slice(0, 1).toUpperCase()}</span>
            <span className="flex-1 truncate">{w.name}</span>
            {w.id === current.id && <Check className="size-4" />}
          </DropdownMenuItem>
        ))}
        {(admin || all.length > 1) && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => navigate("/")}>All workspaces</DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function PageHeader({ title, lede, icon, meta, children }: { title: string; lede?: string; icon?: React.ReactNode; meta?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <header className="mb-8 flex flex-wrap items-end justify-between gap-4">
      <div className="flex min-w-0 items-center gap-4">
        {icon}
        <div className="min-w-0">
          <h1 className="text-[1.95rem] leading-tight font-semibold tracking-[-0.02em]">{title}</h1>
          {meta && <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">{meta}</div>}
          {lede && <p className="mt-1.5 max-w-[62ch] text-muted-foreground">{lede}</p>}
        </div>
      </div>
      {children && <div className="flex flex-wrap gap-2 print:hidden">{children}</div>}
    </header>
  );
}
