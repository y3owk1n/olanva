import { useState, type ReactNode } from "react";
import {
  BookOpen,
  Download,
  Handshake,
  Mail,
  Megaphone,
  MessageCircle,
  MessageSquareText,
  MonitorPlay,
  QrCode,
  Scissors,
  Search,
  TriangleAlert,
  type LucideIcon,
} from "lucide-react";
import { channelOf } from "@olanva/insights/channels";
import { encode } from "uqr";
import { useSearchParams } from "react-router";
import { PageHeader } from "@/app/shell";
import { CopyButton } from "@/components/copy-button";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { usePerformance } from "@/lib/insights";
import { ShortLinks, useShortLinks } from "@/components/short-links";
import { useQueryClient } from "@tanstack/react-query";
import { call } from "@/lib/api";
import { Mark, markOf } from "@/components/logo";
import { can, showError, useWorkspace } from "@/lib/workspace";
import { homeOf } from "@/lib/format";
import { useSources } from "./sources";

type Place = { id: string; label: string; icon: LucideIcon; source: string; medium: string; ad?: true };

const POSTS: Place[] = [
  { id: "email", label: "Email", icon: Mail, source: "newsletter", medium: "email" },
  { id: "instagram", label: "Instagram", icon: MessageCircle, source: "instagram", medium: "social" },
  { id: "facebook", label: "Facebook", icon: MessageCircle, source: "facebook", medium: "social" },
  { id: "linkedin", label: "LinkedIn", icon: MessageCircle, source: "linkedin", medium: "social" },
  { id: "tiktok", label: "TikTok", icon: MonitorPlay, source: "tiktok", medium: "social" },
  { id: "youtube", label: "YouTube", icon: MonitorPlay, source: "youtube", medium: "social" },
  { id: "x", label: "X", icon: MessageCircle, source: "x", medium: "social" },
  { id: "sms", label: "Text message", icon: MessageSquareText, source: "sms", medium: "sms" },
  { id: "print", label: "Print or QR", icon: QrCode, source: "print", medium: "qr" },
  { id: "partner", label: "Partner", icon: Handshake, source: "partner", medium: "affiliate" },
  { id: "other", label: "Another site", icon: BookOpen, source: "", medium: "referral" },
];
const ADS: Place[] = [
  { id: "google-ad", label: "Google ad", icon: Search, source: "google", medium: "cpc", ad: true },
  { id: "meta-ad", label: "Meta ad", icon: Megaphone, source: "facebook", medium: "paid_social", ad: true },
  { id: "linkedin-ad", label: "LinkedIn ad", icon: Megaphone, source: "linkedin", medium: "paid_social", ad: true },
  { id: "tiktok-ad", label: "TikTok ad", icon: Megaphone, source: "tiktok", medium: "paid_social", ad: true },
  { id: "pinterest-ad", label: "Pinterest ad", icon: Megaphone, source: "pinterest", medium: "paid_social", ad: true },
  { id: "snapchat-ad", label: "Snapchat ad", icon: Megaphone, source: "snapchat", medium: "paid_social", ad: true },
  { id: "reddit-ad", label: "Reddit ad", icon: Megaphone, source: "reddit", medium: "paid_social", ad: true },
  { id: "microsoft-ad", label: "Microsoft ad", icon: Search, source: "bing", medium: "cpc", ad: true },
  { id: "chatgpt-ad", label: "ChatGPT ad", icon: Search, source: "openai", medium: "paid", ad: true },
];

const slug = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFC")
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-|-$/g, "");

function pageOf(text: string): URL | undefined {
  const t = text.trim();
  try {
    const u = new URL(/^https?:\/\//i.test(t) ? t : `https://${t}`);
    return u.hostname.includes(".") || u.hostname === "localhost" ? u : undefined;
  } catch {
    return undefined;
  }
}

// The rest of the address stays as it was written. Tags already on it are replaced.
function tagged(u: URL, tags: Record<string, string>) {
  const kept = u.search
    .slice(1)
    .split("&")
    .filter((p) => p && !(p.split("=")[0]! in tags));
  const before = `${u.origin}${u.pathname}?${kept.map((p) => `${p}&`).join("")}`;
  return {
    before,
    after: u.hash,
    parts: Object.entries(tags).map(([k, v]) => ({ key: k, value: encodeURIComponent(v) })),
  };
}

// B259: a link that says where it was shared, filed by the same rule Performance uses.
export function LinksPage() {
  const { ws, path } = useWorkspace();
  const qc = useQueryClient();
  const shorts = useShortLinks().data;
  const [busy, setBusy] = useState(false);
  const sources = useSources();
  const seen =
    usePerformance("90", "last", ws.kind === "leads" ? "leads" : "shop").data?.campaigns.map((c) => c.campaign) ?? [];
  const origins = (sources.data ?? []).filter((s) => s.type === "browser").flatMap((s) => s.origins);
  // Theirs from the moment they are in the field, so their own site's address never lands on top.
  // A landing page sends its own address here (B331).
  const [params] = useSearchParams();
  const [typed, setTyped] = useState<string | undefined>(params.get("page") ?? undefined);
  const [placeId, setPlace] = useState("email");
  const [site, setSite] = useState("");
  const [name, setName] = useState("");

  const page = typed ?? (origins.length ? `${homeOf(origins)}/` : "");
  const place = [...POSTS, ...ADS].find((p) => p.id === placeId)!;
  const u = pageOf(page);
  // A name that differs only in its spelling would split one campaign in two.
  const campaign = seen.find((c) => slug(c) === slug(name)) ?? slug(name);
  const source = place.source || slug(site);
  const link =
    u && campaign && source
      ? tagged(u, { utm_source: source, utm_medium: place.medium, utm_campaign: campaign })
      : undefined;
  const url = link && link.before + link.parts.map((p) => `${p.key}=${p.value}`).join("&") + link.after;
  const uncovered = u && origins.length > 0 && !origins.some((o) => o === u.origin);

  const short = url && shorts?.find((l) => l.to === url)?.url;
  async function shorten() {
    setBusy(true);
    try {
      await call("POST", `${path}/short-links`, {
        name: `${campaign}, ${place.id === "other" ? site.trim() : place.label}`,
        to: url,
      });
      await qc.invalidateQueries({ queryKey: ["short-links", path] });
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader
        title="Campaign links"
        lede="Tag a link before you share it, and Performance knows what it brought."
      />
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="grid gap-8 rounded-xl border bg-card p-5 md:p-6">
          <Field data-invalid={page.trim() !== "" && !u ? true : undefined}>
            <FieldLabel htmlFor="page">Which page should it open?</FieldLabel>
            <Input
              id="page"
              value={page}
              onFocus={() => setTyped(page)}
              onChange={(e) => setTyped(e.target.value)}
              placeholder="shop.example/sale"
              inputMode="url"
              autoCapitalize="off"
              spellCheck={false}
            />
            {page.trim() !== "" && !u && <FieldError>That isn&apos;t a web address yet.</FieldError>}
            {uncovered && (
              <p className="flex gap-2 text-sm">
                <TriangleAlert className="mt-0.5 size-4 shrink-0 text-caution" aria-hidden />
                <span>None of your sources cover {u.host}, so visits there won&apos;t show up here.</span>
              </p>
            )}
          </Field>

          <fieldset className="grid gap-4">
            <legend className="mb-3 text-sm font-medium">Where will you share it?</legend>
            <Places label="In a post or message" places={POSTS} value={placeId} onPick={setPlace} />
            <Places label="In an ad" places={ADS} value={placeId} onPick={setPlace} />
            {placeId === "other" && (
              <Field className="max-w-sm">
                <FieldLabel htmlFor="site">Which site?</FieldLabel>
                <Input id="site" value={site} onChange={(e) => setSite(e.target.value)} placeholder="Garden Weekly" />
              </Field>
            )}
          </fieldset>

          <Field>
            <FieldLabel htmlFor="campaign">What&apos;s the campaign called?</FieldLabel>
            <Input
              id="campaign"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Spring sale"
              className="max-w-sm"
            />
            <FieldDescription>
              {place.ad
                ? "Use the name it has in your ad account, so its cost lines up with what it brought."
                : "Use one name everywhere you share it, to see the places side by side."}
            </FieldDescription>
            {seen.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="mr-1 text-sm text-muted-foreground">Or add to</span>
                {seen.slice(0, 5).map((c) => (
                  <Button
                    key={c}
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 rounded-full px-3 font-normal"
                    onClick={() => setName(c)}
                  >
                    {c}
                  </Button>
                ))}
              </div>
            )}
          </Field>
        </div>

        <section aria-label="Your link" className="grid gap-5 rounded-xl border bg-card p-5 lg:sticky lg:top-6">
          <div>
            <div className="mb-2 flex items-center justify-between gap-2">
              <h2 className="text-lg font-semibold">Your link</h2>
              {url && <CopyButton value={url} label="Copy the link" text="Copy" />}
            </div>
            {link ? (
              <p className="rounded-lg bg-secondary px-3 py-2.5 text-sm leading-relaxed break-all" data-testid="link">
                {link.before}
                {link.parts.map((p, i) => (
                  <span key={p.key}>
                    {i > 0 && "&"}
                    <span className="text-muted-foreground">{p.key}=</span>
                    <span className="font-semibold">{p.value}</span>
                  </span>
                ))}
                {link.after}
              </p>
            ) : (
              <p className="rounded-lg border border-dashed px-3 py-6 text-center text-sm text-muted-foreground">
                {!u ? "Add a page to start." : !campaign ? "Name the campaign to see it." : "Name the site to see it."}
              </p>
            )}
          </div>
          {short ? (
            <div className="flex items-center justify-between gap-2 rounded-lg bg-secondary py-1 pr-1 pl-3">
              <span className="min-w-0 text-sm font-semibold break-all" data-testid="short">
                {short.replace(/^https?:\/\//, "")}
              </span>
              <CopyButton value={short} label="Copy the short link" text="Copy" />
            </div>
          ) : (
            url &&
            can(ws, "edit") && (
              <div className="flex items-center justify-between gap-3">
                <p className="text-sm text-muted-foreground">Counts clicks, and can open another page later.</p>
                <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void shorten()}>
                  <Scissors /> Make it short
                </Button>
              </div>
            )
          )}
          <dl className="grid gap-3 text-sm">
            <Filed term="Channel in Performance">
              {channelOf({ source: source || "site", medium: place.medium, host: null, click: null })}
            </Filed>
            <Filed term="Campaign">
              {campaign || <span className="font-normal text-muted-foreground">Not named yet</span>}
            </Filed>
          </dl>
          {url && url.length < 1500 && <Code url={short || url} name={campaign} />}
        </section>
      </div>
      <ShortLinks />
    </>
  );
}

function Filed({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-t pt-3">
      <dt className="text-muted-foreground">{term}</dt>
      <dd className="min-w-0 truncate font-medium">{children}</dd>
    </div>
  );
}

function Places({
  label,
  places,
  value,
  onPick,
}: {
  label: string;
  places: Place[];
  value: string;
  onPick: (id: string) => void;
}) {
  return (
    <div>
      <p className="mb-2 text-sm text-muted-foreground">{label}</p>
      <ToggleGroup
        type="single"
        variant="outline"
        spacing={2}
        value={value}
        onValueChange={(v) => v && onPick(v)}
        aria-label={label}
        className="flex w-full flex-wrap"
      >
        {places.map((p) => (
          <ToggleGroupItem
            key={p.id}
            value={p.id}
            className="px-3 data-[state=on]:border-primary data-[state=on]:bg-primary data-[state=on]:text-primary-foreground"
          >
            {markOf(p.id) ? <Mark name={p.id} plain={p.id === value} /> : <p.icon aria-hidden />} {p.label}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </div>
  );
}

// Black on white in both themes, with the clear edge a phone needs to find it.
function Code({ url, name }: { url: string; name: string }) {
  const { data, size } = encode(url, { ecc: "M", border: 4 });
  function save() {
    const dot = Math.ceil(1200 / size);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size * dot;
    const at = canvas.getContext("2d")!;
    at.fillStyle = "#fff";
    at.fillRect(0, 0, canvas.width, canvas.height);
    at.fillStyle = "#000";
    data.forEach((row, y) => row.forEach((on, x) => on && at.fillRect(x * dot, y * dot, dot, dot)));
    const a = document.createElement("a");
    a.href = canvas.toDataURL("image/png");
    a.download = `${name}-qr.png`;
    a.click();
  }
  return (
    <div className="flex items-center gap-4 border-t pt-4">
      <svg
        viewBox={`0 0 ${size} ${size}`}
        role="img"
        aria-label="QR code for the link"
        shapeRendering="crispEdges"
        className="size-28 shrink-0 rounded-md border bg-white"
      >
        <path
          fill="#000"
          d={data.flatMap((row, y) => row.flatMap((on, x) => (on ? [`M${x} ${y}h1v1h-1z`] : []))).join("")}
        />
      </svg>
      <div className="grid gap-2">
        <p className="text-sm text-muted-foreground">For posters, packaging and slides.</p>
        <Button type="button" variant="outline" size="sm" className="justify-self-start" onClick={save}>
          <Download /> QR code
        </Button>
      </div>
    </div>
  );
}
