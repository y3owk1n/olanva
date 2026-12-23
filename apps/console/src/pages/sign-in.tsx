import { useState, type FormEvent } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleAlert } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Mark, Wordmark } from "@/app/brand";
import { call, get } from "@/lib/api";

export function SignIn() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [params] = useSearchParams();
  // The company's sign-in comes back here when it lets nobody in.
  const [error, setError] = useState<string | undefined>(
    params.get("error")
      ? "Your company's sign-in worked, but there is no account for you here. Ask whoever runs Olanva to add you."
      : undefined,
  );
  // What this install offers. The usual form shows at once, and gives way when passwords are off.
  const ways = useQuery({
    queryKey: ["sign-in"],
    queryFn: () => get<{ password: boolean; company: string | null }>("/api/sign-in"),
    staleTime: Infinity,
  }).data ?? { password: true, company: null };
  // After the password: a code from their phone, or one of the backup codes (B298).
  const [step, setStep] = useState<"password" | "code" | "backup">("password");
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true);
    setError(undefined);
    try {
      if (step === "password") {
        const r = await call<{ twoFactorRedirect?: boolean }>("POST", "/api/auth/sign-in/email", {
          email: f.get("email"),
          password: f.get("password"),
        });
        if (r.twoFactorRedirect) return setStep("code");
      } else
        await call(
          "POST",
          step === "code" ? "/api/auth/two-factor/verify-totp" : "/api/auth/two-factor/verify-backup-code",
          {
            code: String(f.get("code"))
              .trim()
              .replace(step === "code" ? /\s/g : /^$/, ""),
          },
        );
      await qc.invalidateQueries();
      void navigate("/");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function company() {
    setBusy(true);
    setError(undefined);
    try {
      const r = await call<{ url: string }>("POST", "/api/auth/sign-in/social", {
        provider: "sso",
        callbackURL: "/",
        errorCallbackURL: "/sign-in",
      });
      location.assign(r.url);
    } catch (err) {
      setError((err as Error).message);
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
            {step !== "password" ? (
              <Field key={step}>
                <FieldLabel htmlFor="code">
                  {step === "code" ? "Code from your authenticator app" : "One of your backup codes"}
                </FieldLabel>
                <Input
                  id="code"
                  name="code"
                  inputMode={step === "code" ? "numeric" : "text"}
                  autoComplete="one-time-code"
                  required
                  autoFocus
                  className="bg-card"
                />
              </Field>
            ) : (
              ways.password && (
                <>
                  <Field>
                    <FieldLabel htmlFor="email">Email</FieldLabel>
                    <Input
                      id="email"
                      name="email"
                      type="email"
                      autoComplete="username"
                      required
                      autoFocus
                      className="bg-card"
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="password">Password</FieldLabel>
                    <Input
                      id="password"
                      name="password"
                      type="password"
                      autoComplete="current-password"
                      required
                      className="bg-card"
                    />
                  </Field>
                </>
              )
            )}
            {error && (
              <Alert variant="destructive">
                <CircleAlert />
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
            {(ways.password || step !== "password") && (
              <Button type="submit" disabled={busy} className="mt-1">
                {busy ? "Signing in" : "Sign in"}
              </Button>
            )}
            {ways.company && step === "password" && (
              <Button
                type="button"
                variant={ways.password ? "outline" : "default"}
                disabled={busy}
                onClick={() => void company()}
              >
                Sign in with {ways.company}
              </Button>
            )}
            {step !== "password" && (
              <div className="flex flex-wrap justify-between gap-3 text-sm">
                <Button
                  type="button"
                  variant="link"
                  className="h-auto p-0"
                  onClick={() => (setError(undefined), setStep(step === "code" ? "backup" : "code"))}
                >
                  {step === "code" ? "Use a backup code" : "Use my phone"}
                </Button>
                <Button
                  type="button"
                  variant="link"
                  className="h-auto p-0 text-muted-foreground"
                  onClick={() => (setError(undefined), setStep("password"))}
                >
                  Start again
                </Button>
              </div>
            )}
          </form>
          <p className="mt-8 text-sm text-muted-foreground">No account? Ask whoever runs Olanva to add you.</p>
        </div>
      </div>
      <div
        className="relative m-3 hidden overflow-hidden rounded-[2rem] bg-damson text-draft-foreground lg:block"
        aria-hidden
      >
        <Mark
          settle
          className="absolute -right-[16%] -bottom-[24%] w-[104%] text-[color-mix(in_oklab,var(--damson)_86%,white)]"
        />
        <p className="relative max-w-[15ch] p-12 font-display text-5xl leading-[1.08] font-semibold tracking-[-0.015em] xl:p-16 xl:text-6xl">
          See how you’re selling, and what brings it.
        </p>
      </div>
    </main>
  );
}
