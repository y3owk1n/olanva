import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { CircleAlert } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Mark, Wordmark } from "@/app/brand";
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
    <main className="grid min-h-dvh lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
      <div className="grid place-items-center px-6 py-12">
        <div className="w-full max-w-sm">
          <Wordmark className="text-[2.6rem]" />
          <h1 className="mt-8 text-2xl font-semibold lg:sr-only">See how you&apos;re selling, and what brings it.</h1>
          <form onSubmit={submit} className="mt-9 grid gap-5">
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
          <p className="mt-8 text-sm text-muted-foreground">No account? Ask whoever runs Olanva to add you.</p>
        </div>
      </div>
      <div className="relative m-3 hidden overflow-hidden rounded-[2rem] bg-draft text-draft-foreground lg:block" aria-hidden>
        <Mark settle className="absolute -right-[16%] -bottom-[24%] w-[104%] text-[color-mix(in_oklab,var(--draft)_86%,white)]" />
        <p className="relative max-w-[15ch] p-12 font-display text-5xl leading-[1.08] font-semibold tracking-[-0.015em] xl:p-16 xl:text-6xl">See how you’re selling, and what brings it.</p>
      </div>
    </main>
  );
}
