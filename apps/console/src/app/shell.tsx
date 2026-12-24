import { useEffect, useState } from "react";
import { Check, ChevronDown, ChevronsUpDown, Search } from "lucide-react";
import {
  Navigate,
  NavLink,
  Outlet,
  useLocation,
  useMatch,
  useNavigate,
  useParams,
  useResolvedPath,
} from "react-router";
import { toast } from "sonner";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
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
import { REPORT_PAGES, ROLE } from "@/lib/roles";
import { Failed, useMe, useWorkspaces, WorkspaceProvider } from "@/lib/workspace";
import { Account } from "./account";
import { Wordmark } from "./brand";
import { DraftBar } from "./draft-bar";
import { Find, FindButton } from "./find";
import { NAV, pagesOf, type Item } from "./nav";
import { lost } from "@/lib/missing";

export function Shell() {
  const { ws: id } = useParams();
  // The page this is on, as /w/<id>/<section>.
  const section = useLocation().pathname.split("/")[3] ?? "";
  const me = useMe();
  const list = useWorkspaces();
  const [finding, setFinding] = useState(false);

  if (me.error instanceof ApiFailure && me.error.status === 401) return <Navigate to="/sign-in" replace />;
  const failed = lost(me, list);
  if (failed)
    return (
      <main className="p-10">
        <Failed error={failed} retry={() => void Promise.all([me.refetch(), list.refetch()])} />
      </main>
    );
  if (!me.data || !list.data) return null;
  // B142: a workspace the user is not in is not shown, as if it did not exist.
  const ws = list.data.find((w) => w.id === id);
  if (!ws) return <NotYours />;
  if (ws.role === "reports" && !REPORT_PAGES.includes(section))
    return <Navigate to={`/w/${ws.id}/performance`} replace />;

  return (
    <WorkspaceProvider value={{ me: me.data, ws, path: `/w/${ws.id}` }}>
      <SidebarProvider>
        <Sidebar>
          <SidebarHeader role="banner" className="gap-3 px-3 pt-4">
            <Wordmark className="px-2 text-xl" />
            <WorkspaceSwitcher current={ws} all={list.data} admin={me.data.instanceAdmin} />
            <FindButton onOpen={() => setFinding(true)} />
          </SidebarHeader>
          <SidebarContent>
            <nav aria-label="Workspace">
              {NAV.map((g, i) => {
                const items = pagesOf(ws, g.items);
                if (!items.length) return null;
                const menu = (
                  <SidebarGroupContent>
                    <SidebarMenu>
                      {items.map((n) => (
                        <NavItem key={n.to} item={n} />
                      ))}
                    </SidebarMenu>
                  </SidebarGroupContent>
                );
                if (g.folded)
                  return (
                    <Folded key={g.label} label={g.label!} here={items.some((n) => n.to === section)}>
                      {menu}
                    </Folded>
                  );
                return (
                  <SidebarGroup key={g.label ?? i} className="py-1">
                    {g.label && <SidebarGroupLabel className="h-7">{g.label}</SidebarGroupLabel>}
                    {menu}
                  </SidebarGroup>
                );
              })}
            </nav>
          </SidebarContent>
          <SidebarFooter className="px-3 pb-4">
            <Me email={me.data.email} ws={ws} />
          </SidebarFooter>
        </Sidebar>
        <SidebarInset className="min-w-0">
          <header className="sticky top-0 z-30 flex items-center gap-3 border-b bg-background/95 px-4 py-2.5 backdrop-blur lg:hidden">
            <SidebarTrigger aria-label="Open menu" />
            <Wordmark className="text-lg" />
            <span className="ml-auto truncate text-sm text-muted-foreground">{ws.name}</span>
            <button
              type="button"
              aria-label="Find anything"
              onClick={() => setFinding(true)}
              className="-mr-1 grid size-9 shrink-0 place-items-center rounded-md outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50"
            >
              <Search className="size-5" />
            </button>
          </header>
          <main className="mx-auto w-full max-w-6xl min-w-0 flex-1 px-4 pt-6 pb-28 sm:px-6 md:px-10 md:pt-10">
            <Outlet />
          </main>
          {ws.role !== "reports" && <DraftBar />}
        </SidebarInset>
        <Find open={finding} onOpenChange={setFinding} all={list.data} />
      </SidebarProvider>
    </WorkspaceProvider>
  );
}

// The same words whether there is one or not (B142).
function NotYours() {
  useEffect(() => {
    toast.error("That workspace isn't one of yours. Ask someone in it to add you.", { id: "not-yours" });
  }, []);
  return <Navigate to="/" replace />;
}

function Me({ email, ws }: { email: string; ws: Workspace }) {
  const { setOpenMobile } = useSidebar();
  return <Account email={email} ws={ws} onGo={() => setOpenMobile(false)} />;
}

// Open while one of its pages is, or once opened, which this browser remembers.
function Folded({ label, here, children }: { label: string; here: boolean; children: React.ReactNode }) {
  const [kept, setKept] = useState(() => localStorage.getItem("ol-setup-open") === "1");
  const open = kept || here;
  return (
    <Collapsible
      open={open}
      onOpenChange={(o) => {
        setKept(o);
        localStorage.setItem("ol-setup-open", o ? "1" : "0");
      }}
    >
      <SidebarGroup className="py-1">
        <SidebarGroupLabel asChild className="h-8 hover:text-foreground">
          <CollapsibleTrigger className="group/fold w-full" disabled={here}>
            {label}
            <ChevronDown
              className="ml-auto size-4 transition-transform duration-200 ease-out group-data-[state=closed]/fold:-rotate-90"
              aria-hidden
            />
          </CollapsibleTrigger>
        </SidebarGroupLabel>
        <CollapsibleContent className="overflow-hidden data-[state=closed]:animate-collapsible-up data-[state=open]:animate-collapsible-down">
          {children}
        </CollapsibleContent>
      </SidebarGroup>
    </Collapsible>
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
      <DropdownMenuTrigger className="flex w-full items-center gap-2.5 rounded-md border bg-card px-2.5 py-2 text-left shadow-xs outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50">
        <span className="sr-only">Workspace</span>
        <span
          aria-hidden
          className="grid size-8 shrink-0 place-items-center rounded-md bg-primary text-sm font-semibold text-primary-foreground"
        >
          {current.name.slice(0, 1).toUpperCase()}
        </span>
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
            <span className="grid size-6 place-items-center rounded bg-secondary text-xs font-semibold">
              {w.name.slice(0, 1).toUpperCase()}
            </span>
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

export function PageHeader({
  title,
  lede,
  icon,
  meta,
  children,
}: {
  title: string;
  lede?: string;
  icon?: React.ReactNode;
  meta?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <header className="mb-8 flex flex-wrap items-end justify-between gap-4">
      <div className="flex min-w-0 items-center gap-4">
        {icon}
        <div className="min-w-0">
          <h1 className="text-[2.1rem] leading-tight font-semibold tracking-[-0.012em]">{title}</h1>
          {meta && <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">{meta}</div>}
          {lede && <p className="mt-1.5 max-w-[62ch] text-muted-foreground">{lede}</p>}
        </div>
      </div>
      {children && <div className="flex flex-wrap gap-2 print:hidden">{children}</div>}
    </header>
  );
}
