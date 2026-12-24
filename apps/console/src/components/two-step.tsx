import { useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { renderSVG } from "uqr";
import { toast } from "sonner";
import { CopyButton } from "@/components/copy-button";
import { TextField } from "@/components/text-field";
import { Button } from "@/components/ui/button";
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { call } from "@/lib/api";

// B298: a code from an app on the phone, asked for after the password.

type Made = { totpURI: string; backupCodes: string[] };

// Whether it is in a dialog or on a page of its own, the steps are the same.
function Heading({ page, title, children }: { page: boolean; title: string; children: string }) {
  if (page)
    return (
      <div>
        <h1 className="text-2xl font-semibold">{title}</h1>
        <p className="mt-2 text-muted-foreground">{children}</p>
      </div>
    );
  return (
    <DialogHeader>
      <DialogTitle>{title}</DialogTitle>
      <DialogDescription>{children}</DialogDescription>
    </DialogHeader>
  );
}

export function TurnOnTwoStep({ page = false, onDone }: { page?: boolean; onDone: () => void }) {
  const qc = useQueryClient();
  const [made, setMade] = useState<Made>();
  const [proved, setProved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [wrong, setWrong] = useState("");
  const submit = (fn: (f: FormData) => Promise<void>) => async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true);
    setWrong("");
    try {
      await fn(f);
    } catch (err) {
      setWrong((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const problem = wrong && (
    <p role="alert" className="text-sm text-destructive">
      {wrong}
    </p>
  );
  const foot = (button: React.ReactNode) => (page ? <div>{button}</div> : <DialogFooter>{button}</DialogFooter>);

  if (!made)
    return (
      <form
        className="grid gap-4"
        onSubmit={submit(async (f) =>
          setMade(await call<Made>("POST", "/api/auth/two-factor/enable", { password: f.get("password") })),
        )}
      >
        <Heading page={page} title="Turn on two-step sign-in">
          Signing in will ask for your password, then a code from your phone. A stolen password alone opens nothing.
        </Heading>
        <TextField
          label="Your password"
          name="password"
          type="password"
          autoComplete="current-password"
          required
          autoFocus
        />
        {problem}
        {foot(
          <Button type="submit" disabled={busy}>
            Continue
          </Button>,
        )}
      </form>
    );
  if (!proved) {
    const secret = new URL(made.totpURI).searchParams.get("secret") ?? "";
    return (
      <form
        className="grid gap-4"
        onSubmit={submit(async (f) => {
          await call("POST", "/api/auth/two-factor/verify-totp", { code: String(f.get("code")).replace(/\s/g, "") });
          setProved(true);
        })}
      >
        <Heading page={page} title="Scan this with your authenticator app">
          Such as Google Authenticator, Microsoft Authenticator or 1Password. Then type the code it shows.
        </Heading>
        <div
          role="img"
          aria-label="QR code for your authenticator app"
          className="mx-auto size-48 rounded-lg bg-white p-2 [&_svg]:size-full"
          dangerouslySetInnerHTML={{ __html: renderSVG(made.totpURI, { border: 1 }) }}
        />
        <div className="flex flex-wrap items-center justify-center gap-x-2 text-sm text-muted-foreground">
          Can&apos;t scan it? Type this key:{" "}
          <code className="font-mono text-foreground break-all">{secret.match(/.{1,4}/g)?.join(" ")}</code>
          <CopyButton value={secret} label="Copy the key" />
        </div>
        <TextField
          label="Code"
          name="code"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9 ]{6,7}"
          maxLength={7}
          required
          autoFocus
        />
        {problem}
        {foot(
          <Button type="submit" disabled={busy}>
            Turn it on
          </Button>,
        )}
      </form>
    );
  }
  return (
    <div className="grid gap-4">
      <Heading page={page} title="Keep these somewhere safe">
        Each signs you in once if you lose your phone. They are shown only now.
      </Heading>
      <ul
        aria-label="Backup codes"
        className="grid grid-cols-2 gap-x-6 gap-y-1.5 rounded-lg border bg-card px-5 py-4 font-mono text-sm"
      >
        {made.backupCodes.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ul>
      <div className="-ml-2">
        <CopyButton value={made.backupCodes.join("\n")} label="Copy them, the backup codes" text="Copy them" />
      </div>
      {foot(
        <Button
          onClick={() => {
            toast.success("Two-step sign-in is on");
            void qc.invalidateQueries();
            onDone();
          }}
        >
          I&apos;ve kept them
        </Button>,
      )}
    </div>
  );
}

export function TurnOffTwoStep({ onDone }: { onDone: () => void }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [wrong, setWrong] = useState("");
  return (
    <form
      className="grid gap-4"
      onSubmit={async (e) => {
        e.preventDefault();
        const password = new FormData(e.currentTarget).get("password");
        setBusy(true);
        setWrong("");
        try {
          await call("POST", "/api/auth/two-factor/disable", { password });
          await qc.invalidateQueries({ queryKey: ["me"] });
          toast.success("Two-step sign-in is off");
          onDone();
        } catch (err) {
          setWrong((err as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <Heading page={false} title="Turn off two-step sign-in">
        Your password alone will be enough to sign in.
      </Heading>
      <TextField
        label="Your password"
        name="password"
        type="password"
        autoComplete="current-password"
        required
        autoFocus
      />
      {wrong && (
        <p role="alert" className="text-sm text-destructive">
          {wrong}
        </p>
      )}
      <DialogFooter>
        <Button type="submit" variant="destructive" disabled={busy}>
          Turn it off
        </Button>
      </DialogFooter>
    </form>
  );
}
