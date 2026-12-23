import { z } from "zod";

// The source connector contract (D27), the mirror of a destination module.

// A webhook request as the vendor sent it. raw is the bytes signatures cover, body their text.
// headers: every one it came with, by lowercase name.
export type Hook = {
  header(name: string): string | undefined;
  headers?: Readonly<Record<string, string>>;
  raw: Buffer;
  body: string;
};

// An event a connector makes. dedupKey gives its id, so a vendor's retry or a second read of the
// same change is the same event (D8). A key is the source's own unless shared says the site's own
// event uses it too (an order id, B181), when the two are one event. A CRM's own ids go in
// context.externalIds (D13). consent: purposes a record field grants or denies, with when that
// field changed (B59, D31).
// A pull connector names the record an event came from (record), so its consent fields count only
// when they change. since: the time to give a field seen for the first time, the earliest it
// can have changed (the record's creation), so an old opt-in never outdates a newer choice.
export type SourceEvent = {
  type: "track" | "identify";
  event?: string;
  dedupKey: string;
  shared?: boolean;
  record?: string;
  anonymousId?: string;
  consent?: { purpose: string; granted: boolean; at: string; since?: string }[];
  // A code page.code() gave a visitor, who passed it on, as in a chat. The event is then of the visit
  // that made it, and the site's own answer on consent stands in place of any here (B354).
  code?: string;
  // The ad that brought them, by its platform's own id. Its campaign is filled in when that
  // platform's costs are connected (B355). campaign: its id, when the vendor says that and not the ad.
  ad?: { platform: string; id?: string; campaign?: string };
  timestamp?: string;
  userId?: string;
  traits?: Record<string, unknown>;
  properties?: Record<string, unknown>;
  context?: Record<string, unknown>;
};

// ignored: a signed record this connector does not read (a topic not mapped), answered 2xx.
// rejected: a record it should read but cannot, counted with its reason (B189). A reason is fixed
// text, never data from the record, since reasons are counted by their text.
export type Mapped = { events: SourceEvent[] } | { ignored: string } | { rejected: string };

// One page of a pull: its events, what could not be read, and the cursor to resume after it.
// account: the app account read, so its events never go back to it (B187).
export type Page = {
  events: SourceEvent[];
  rejected: { reason: string; sample: string }[];
  cursor: unknown;
  account?: string;
};

// start: when the source was connected. A first pull reads only what changed since then.
export type PullInput<S> = {
  cursor: unknown;
  start: Date;
  settings: S;
  secrets: Record<string, string>;
  now: Date;
  fetch: typeof fetch;
};

// What one campaign cost on one day, in the ad account's own time zone and currency (B257). channel is
// where its clicks show in Performance. whole: the account's day in all, for a platform that no longer lists
// campaigns put away. What the listed ones don't add up to is kept as one line (B366).
export type Cost = {
  day: string;
  campaignId: string;
  campaign: string;
  channel: "Paid search" | "Paid social" | "Display ads";
  spend: number;
  currency: string;
  clicks?: number;
  impressions?: number;
  whole?: true;
};
// What one ad cost on one day, in a campaign costs() has too (B382). group is what the platform keeps ads in,
// such as an ad set. An ad is found by its id on a link's utm_content, else by its name.
export type AdCost = {
  day: string;
  campaignId: string;
  groupId: string;
  group: string;
  adId: string;
  ad: string;
  spend: number;
  currency: string;
  clicks?: number;
  impressions?: number;
};
// from and to are days, both included.
export type CostInput<S> = {
  from: string;
  to: string;
  settings: S;
  secrets: Record<string, string>;
  now: Date;
  fetch: typeof fetch;
};

export type AdInput<S> = { settings: S; secrets: Record<string, string>; now: Date; fetch: typeof fetch };

type Common<S> = {
  name: string;
  title: string;
  settings: z.ZodType<S>;
  // Setting keys that hold credentials, kept in a connection (D19, D32).
  secrets: readonly string[];
  // How many days its credentials last from when they are made, when they end by themselves. Home
  // warns before they do (B283).
  secretDays?: number;
  // What it brings, in a few words beside its name.
  about?: string;
  // Where in the vendor's own screens each setting comes from.
  guide?: readonly string[];
  // Its external id types that are only unique within one account, such as a shop's customer 5. A
  // second account in a workspace has these and its order ids kept apart (B344).
  ownIds?: readonly string[];
  // A CRM's records: its events go to ads as the CRM's own (B186).
  crm?: true;
};

export type SourceModule<S = Record<string, unknown>> = Common<S> &
  (
    | {
        kind: "webhook";
        // Undefined when the request is the vendor's, else why not (B180).
        verify(hook: Hook, settings: S, secrets: Record<string, string>, now: Date): string | undefined;
        // The answer to a vendor that asks an address to prove itself with a GET, or undefined to refuse.
        greet?(
          query: Readonly<Record<string, string>>,
          settings: S,
          secrets: Record<string, string>,
        ): string | undefined;
        // Tells the vendor this source's address, for one whose screens have no place to paste it. Run once, as
        // the source is connected, and what it throws is shown and the source isn't made. It is given what
        // verify will be, so a signing key can be worked out from the secrets.
        subscribe?(input: {
          url: string;
          settings: S;
          secrets: Record<string, string>;
          fetch: typeof fetch;
        }): Promise<void>;
        // Pure: the events one webhook request becomes. context.arrived says someone came to the
        // business by this and not by its site, so it is a visit with the campaign it names (B355).
        hook(hook: Hook, settings: S): Mapped;
      }
    | {
        kind: "pull";
        // Pages of what changed since the cursor, oldest first. Each page is kept with its cursor,
        // so a restart resumes after the last page kept (B183).
        pull(input: PullInput<S>): AsyncGenerator<Page>;
      }
    | {
        kind: "costs";
        // Whose ads they are, such as "meta". A sale counts for them when its link or click says so.
        platform: string;
        // Every campaign's cost for each day asked. Read again hourly, as platforms correct past days.
        costs(input: CostInput<S>): Promise<Cost[]>;
        // Every ad's cost for each day asked, a week at most, for a platform that says. What its ads don't add up
        // to stays with the campaign.
        adCosts?(input: CostInput<S>): Promise<AdCost[]>;
        // The campaign an ad is in, or undefined when it can't be read.
        campaignOf?(ad: string, input: AdInput<S>): Promise<{ id: string; name: string } | undefined>;
      }
    | {
        // Its script runs on the workspace's websites and tracks what happens there (D60). The script is
        // a PagePart (browser.ts), named in the manifest. Its settings are on the page for anyone to
        // read, so it has no secrets.
        kind: "page";
        // Its event carries page.code() as code, which the visitor passes on, as in a chat. Leads
        // then finds their visit by it (B346).
        codes?: true;
        // It asks visitors what they allow, and counts nothing itself (D71).
        asksConsent?: true;
        // How the business sees it work for itself, shown until the first one is counted.
        tryIt?: string;
        // Code for a site's developer to use it in a design of their own (D69).
        ownCode?: string;
      }
  );

export function defineSource<S>(m: SourceModule<S>): SourceModule<S> {
  return m;
}

// Which payment was for which order, for an app whose refund names only the payment (B269). Quiet, with order_id
// and payment_id.
export const PAYMENT_KNOWN = "Payment Known";

// A setting that names an event. It is picked from a list, never typed.
export const eventSetting = (fallback: string, title = "Counts as") =>
  z.string().trim().min(1).max(200).default(fallback).meta({ title, pick: "event" });

// A setting that is a colour, picked and kept as #rrggbb.
export const colourSetting = (fallback: string, title: string) =>
  z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^#[0-9a-f]{6}$/, "a colour such as #2f2428")
    .default(fallback)
    .meta({ title, pick: "colour" });

// A value at a dotted path, as "customer.email".
export function at(value: unknown, path: string): unknown {
  let v = value;
  for (const k of path.split("."))
    v = v !== null && typeof v === "object" ? (v as Record<string, unknown>)[k] : undefined;
  return v;
}

// JSON with integers too long for a number (Shopify's ids pass 2^53) read as text.
export function lossless(text: string): unknown {
  return JSON.parse(text.replace(/([:,[]\s*)(-?\d{16,})(?=\s*[,}\]])/g, '$1"$2"'));
}

export const text = (v: unknown): string | undefined =>
  typeof v === "string" && v !== "" ? v : typeof v === "number" ? String(v) : undefined;
