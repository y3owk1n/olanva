import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { CircleAlert } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Wordmark } from "@/app/brand";
import { call } from "@/lib/api";

export function SignIn() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true);
    setError(undefined);
    try {
      await call("POST", "/api/auth/sign-in/email", { email: f.get("email"), password: f.get("password") });
      await qc.invalidateQueries();
      navigate("/");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="grid min-h-dvh place-items-center px-6">
      <div className="w-full max-w-sm">
        <Wordmark className="text-4xl" />
        <p className="mt-3 text-muted-foreground">Sign in to manage where your site's events go.</p>
        <form onSubmit={submit} className="mt-10 grid gap-5">
          <Field>
            <FieldLabel htmlFor="email">Email</FieldLabel>
            <Input id="email" name="email" type="email" autoComplete="username" required autoFocus className="bg-card" />
          </Field>
          <Field>
            <FieldLabel htmlFor="password">Password</FieldLabel>
            <Input id="password" name="password" type="password" autoComplete="current-password" required className="bg-card" />
          </Field>
          {error && (
            <Alert variant="destructive">
              <CircleAlert />
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <Button type="submit" disabled={busy} className="mt-1">
            {busy ? "Signing in" : "Sign in"}
          </Button>
        </form>
        <p className="mt-8 text-sm text-muted-foreground">No account? Ask whoever runs Fluxwren to add you.</p>
      </div>
    </main>
  );
}
