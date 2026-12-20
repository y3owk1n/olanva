import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { call } from "@/lib/api";
import { showError } from "@/lib/workspace";
import { Field } from "@/pages/health";

// The signed-in user's email with Change password and Sign out.
export function Account({ email }: { email: string }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  async function signOut() {
    await call("POST", "/api/auth/sign-out", {});
    qc.clear();
    navigate("/sign-in");
  }
  return (
    <div className="text-sm">
      <p className="truncate text-muted-foreground" title={email}>
        {email}
      </p>
      <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 whitespace-nowrap">
        <ChangePassword />
        <button type="button" onClick={signOut} className="underline-offset-4 hover:underline">
          Sign out
        </button>
      </div>
    </div>
  );
}

// Replaces the one-time password an admin handed out. Other sessions are signed out.
export function ChangePassword() {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    if (f.get("next") !== f.get("again")) return toast.error("The new passwords do not match");
    setBusy(true);
    try {
      await call("POST", "/api/auth/change-password", { currentPassword: f.get("current"), newPassword: f.get("next"), revokeOtherSessions: true });
      toast.success("Password changed. Other sessions are signed out");
      setOpen(false);
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <button type="button" className="underline-offset-4 hover:underline">
          Change password
        </button>
      </DialogTrigger>
      <DialogContent>
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>Change password</DialogTitle>
            <DialogDescription>At least 12 characters.</DialogDescription>
          </DialogHeader>
          <Field label="Current password" name="current" type="password" autoComplete="current-password" required />
          <Field label="New password" name="next" type="password" autoComplete="new-password" minLength={12} required />
          <Field label="New password again" name="again" type="password" autoComplete="new-password" minLength={12} required />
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
