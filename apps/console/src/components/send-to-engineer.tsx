import { Send } from "lucide-react";
import { useState } from "react";
import { CopyButton } from "@/components/copy-button";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { call } from "@/lib/api";
import { when } from "@/lib/format";
import { showError, useWorkspace } from "@/lib/workspace";

const PLATFORMS = {
  auto: "Detect from the site",
  nextjs: "Next.js",
  vercel: "Vercel",
  netlify: "Netlify",
  cloudflare: "Cloudflare",
  nginx: "nginx",
  caddy: "Caddy",
};

// B171: a link to the install page with the keys and the platform's snippet filled in.
export function SendToEngineer() {
  const { path } = useWorkspace();
  const [platform, setPlatform] = useState("auto");
  const [link, setLink] = useState<{ url: string; platform: string | null; expiresAt: string }>();
  const [busy, setBusy] = useState(false);

  async function create() {
    setBusy(true);
    try {
      setLink(await call("POST", `${path}/install-links`, platform === "auto" ? {} : { platform }));
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog onOpenChange={(o) => !o && setLink(undefined)}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          <Send aria-hidden />
          Send to developer
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Send the install steps</DialogTitle>
          <DialogDescription>
            Anyone with the link can see the install steps and write keys for 7 days. It holds no secrets.
          </DialogDescription>
        </DialogHeader>
        {link ? (
          <Field>
            <FieldLabel htmlFor="install-url">Install page</FieldLabel>
            <InputGroup>
              <InputGroupInput
                id="install-url"
                readOnly
                value={link.url}
                onFocus={(e) => e.currentTarget.select()}
                className="font-mono text-xs"
              />
              <InputGroupAddon align="inline-end">
                <CopyButton value={link.url} label={"Copy the link"} />
              </InputGroupAddon>
            </InputGroup>
            <FieldDescription>
              {link.platform
                ? `Filled in for ${PLATFORMS[link.platform as keyof typeof PLATFORMS] ?? link.platform}.`
                : "The platform was not detected, so the page shows every platform."}{" "}
              Works until {when(link.expiresAt)}.
            </FieldDescription>
          </Field>
        ) : (
          <>
            <Field>
              <FieldLabel htmlFor="platform">Site platform</FieldLabel>
              <Select value={platform} onValueChange={setPlatform}>
                <SelectTrigger id="platform" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Object.entries(PLATFORMS).map(([k, v]) => (
                    <SelectItem key={k} value={k}>
                      {v}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <DialogFooter>
              <Button onClick={create} disabled={busy}>
                Create link
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
