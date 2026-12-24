import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import {
  ChevronsUpDown,
  Blocks,
  KeyRound,
  LayoutGrid,
  LogOut,
  Monitor,
  Moon,
  Newspaper,
  ShieldCheck,
  Sun,
  UsersRound,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { call, type Workspace } from "@/lib/api";
import { LOOKS, setLook, useLook, type Look } from "@/lib/look";
import { useNews } from "@/lib/whats-new";
import { showError, useMe } from "@/lib/workspace";
import { TurnOffTwoStep, TurnOnTwoStep } from "@/components/two-step";
import { TextField } from "@/components/text-field";
import { WhatsNew } from "@/components/whats-new";

const LOOK_ICON = { system: Monitor, light: Sun, dark: Moon };
const initials = (email: string) => email.slice(0, 2).toUpperCase();

// The signed-in user: change password, sign out, and the pages outside a workspace.
// onGo: they followed a link from it to a page of the workspace.
export function Account({
  email,
  compact = false,
  ws,
  onGo,
}: {
  email: string;
  compact?: boolean;
  ws?: Workspace;
  onGo?: () => void;
}) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [changing, setChanging] = useState(false);
  const [step, setStep] = useState(false);
  const news = useNews();
  // How many were new when it was opened, which stay marked while they are read.
  const [reading, setReading] = useState(0);
  const [newsOpen, setNewsOpen] = useState(false);
  const me = useMe().data;
  const look = useLook();
  const LookIcon = LOOK_ICON[look];
  // Kept as it was when opened, so turning it on ends on the backup codes.
  const [had, setHad] = useState(false);
  async function signOut() {
    await call("POST", "/api/auth/sign-out", {});
    qc.clear();
    void navigate("/sign-in");
  }
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            className={compact ? "h-auto gap-2 px-2 py-1.5" : "h-auto w-full justify-start gap-2.5 px-2 py-2"}
          >
            <span className="sr-only">Your account{news.fresh > 0 && ", with something new"}</span>
            <span className="relative" aria-hidden>
              <Avatar className="size-7 rounded-md">
                <AvatarFallback className="rounded-md bg-primary text-[11px] font-semibold text-primary-foreground">
                  {initials(email)}
                </AvatarFallback>
              </Avatar>
              {news.fresh > 0 && (
                <span className="absolute -top-1 -right-1 size-2.5 rounded-full bg-flow ring-2 ring-background" />
              )}
            </span>
            <span
              className={
                compact
                  ? "hidden truncate text-sm font-normal sm:inline"
                  : "min-w-0 flex-1 truncate text-left text-sm font-normal"
              }
            >
              {email}
            </span>
            <ChevronsUpDown className="size-4 text-muted-foreground" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" side={compact ? "bottom" : "top"} className="w-60">
          <DropdownMenuLabel className="truncate font-normal text-muted-foreground">{email}</DropdownMenuLabel>
          <DropdownMenuSeparator />
          {/* The pages outside a workspace carry these in their header. */}
          {!compact && (
            <>
              <DropdownMenuItem asChild>
                <Link to="/">
                  <LayoutGrid /> All workspaces
                </Link>
              </DropdownMenuItem>
              <DropdownMenuItem asChild>
                <Link to="/tools">
                  <Blocks /> Tools
                </Link>
              </DropdownMenuItem>
              {me?.instanceAdmin && (
                <DropdownMenuItem asChild>
                  <Link to="/accounts">
                    <UsersRound /> Accounts
                  </Link>
                </DropdownMenuItem>
              )}
              <DropdownMenuSeparator />
            </>
          )}
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <LookIcon /> Appearance
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              {/* Kept open, so each can be tried. */}
              <DropdownMenuRadioGroup value={look} onValueChange={(v) => setLook(v as Look)}>
                {(Object.keys(LOOKS) as Look[]).map((k) => (
                  <DropdownMenuRadioItem key={k} value={k} onSelect={(e) => e.preventDefault()}>
                    {LOOKS[k]}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuItem onSelect={() => (setReading(news.fresh), setNewsOpen(true), news.read())}>
            <Newspaper /> What's new
            {news.fresh > 0 && (
              <Badge variant="secondary" className="ml-auto">
                {news.fresh}
              </Badge>
            )}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setChanging(true)}>
            <KeyRound /> Change password
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => (setHad(me?.twoStep ?? false), setStep(true))}>
            <ShieldCheck /> Two-step sign-in
            <span className="ml-auto text-xs text-muted-foreground">{me?.twoStep ? "On" : "Off"}</span>
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void signOut()}>
            <LogOut /> Sign out
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <WhatsNew open={newsOpen} fresh={reading} ws={ws} onOpenChange={setNewsOpen} onGo={onGo} />
      <ChangePassword open={changing} onOpenChange={setChanging} />
      <Dialog open={step} onOpenChange={setStep}>
        <DialogContent>
          {had ? <TurnOffTwoStep onDone={() => setStep(false)} /> : <TurnOnTwoStep onDone={() => setStep(false)} />}
        </DialogContent>
      </Dialog>
    </>
  );
}

// Replaces the one-time password an admin handed out. Other sessions are signed out.
function ChangePassword({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    if (f.get("next") !== f.get("again")) return toast.error("The new passwords do not match");
    setBusy(true);
    try {
      await call("POST", "/api/auth/change-password", {
        currentPassword: f.get("current"),
        newPassword: f.get("next"),
        revokeOtherSessions: true,
      });
      toast.success("Password changed. Other sessions are signed out");
      onOpenChange(false);
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>Change password</DialogTitle>
            <DialogDescription>At least 12 characters. Your other sessions are signed out.</DialogDescription>
          </DialogHeader>
          <TextField label="Current password" name="current" type="password" autoComplete="current-password" required />
          <TextField
            label="New password"
            name="next"
            type="password"
            autoComplete="new-password"
            minLength={12}
            required
          />
          <TextField
            label="New password again"
            name="again"
            type="password"
            autoComplete="new-password"
            minLength={12}
            required
          />
          <DialogFooter>
            <Button type="submit" disabled={busy}>
              Change password
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
