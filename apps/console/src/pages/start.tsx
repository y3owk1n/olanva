import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleAlert } from "lucide-react";
import { Navigate, useNavigate } from "react-router";
import type { SignInWays } from "@olanva/api-types";
import { Entrance } from "@/components/entrance";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { call, get } from "@/lib/api";
import { WAYS } from "@/lib/ways";

// B384: the first account of a new install. The link in the server's logs carries the code after a #, which a
// browser sends to nobody.
export function Start() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const ways = useQuery({ queryKey: WAYS, queryFn: () => get<SignInWays>("/api/sign-in"), staleTime: Infinity }).data;
  const [carried] = useState(() => decodeURIComponent(location.hash.slice(1)));
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  if (!ways) return null;
  // Someone signed in goes on to their workspaces, and anyone else to the sign-in page.
  if (!ways.first && !busy) return <Navigate to="/" replace />;

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const [email, password] = [f.get("email"), f.get("password") ?? undefined];
    setBusy(true);
    setError(undefined);
    try {
      await call("POST", "/api/first-account", { code: f.get("code"), email, password });
      if (password) await call("POST", "/api/auth/sign-in/email", { email, password });
      await qc.invalidateQueries();
      void navigate(password ? "/" : "/sign-in");
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <Entrance>
      <h2 className="mt-9 text-xl font-semibold">Make the first account</h2>
      <p className="mt-1.5 text-sm text-muted-foreground">It runs this Olanva, and can add everyone else.</p>
      <form onSubmit={submit} className="mt-6 grid gap-5">
        <Field>
          <FieldLabel htmlFor="code">Code from the server</FieldLabel>
          <Input
            id="code"
            name="code"
            defaultValue={carried}
            autoComplete="off"
            required
            autoFocus={!carried}
            className="bg-card font-mono"
          />
          {!carried && (
            <FieldDescription>
              On the server, run <code className="font-mono text-foreground">docker compose logs setup</code>
            </FieldDescription>
          )}
        </Field>
        <Field>
          <FieldLabel htmlFor="email">Your email</FieldLabel>
          <Input
            id="email"
            name="email"
            type="email"
            autoComplete="username"
            required
            autoFocus={!!carried}
            className="bg-card"
          />
        </Field>
        {ways.password && (
          <Field>
            <FieldLabel htmlFor="password">New password</FieldLabel>
            <Input
              id="password"
              name="password"
              type="password"
              autoComplete="new-password"
              minLength={12}
              maxLength={128}
              required
              className="bg-card"
            />
            <FieldDescription>At least 12 characters</FieldDescription>
          </Field>
        )}
        {error && (
          <Alert variant="destructive">
            <CircleAlert />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <Button type="submit" disabled={busy} className="mt-1">
          {busy ? "Making it" : "Make my account"}
        </Button>
      </form>
    </Entrance>
  );
}
