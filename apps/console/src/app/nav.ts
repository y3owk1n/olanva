import type { LucideIcon } from "lucide-react";
import {
  Activity,
  Building2,
  Cable,
  ChartLine,
  Fingerprint,
  HeartPulse,
  History,
  House,
  Inbox,
  Link2,
  LayoutTemplate,
  ListChecks,
  Megaphone,
  Merge,
  Send,
  Settings,
  ShieldCheck,
  Split,
  Store,
  UserRound,
  Users,
  Waypoints,
} from "lucide-react";
import type { Workspace } from "@/lib/api";
import { REPORT_PAGES } from "@/lib/roles";

// words are what else someone might call the page, for finding it.
export type Item = {
  to: string;
  words: string;
  label: string;
  icon: LucideIcon;
  end?: boolean;
  roles?: Workspace["role"][];
  companies?: true;
  leads?: true;
};

// The way a marketer thinks of it: how it's going, who the people are, what comes in and where it
// goes. What is set up once, or looked at when something is off, is folded away.
export const NAV: { label?: string; folded?: true; items: Item[] }[] = [
  { items: [{ to: "", words: "overview start dashboard", label: "Home", icon: House, end: true }] },
  {
    label: "How it's going",
    items: [
      {
        to: "performance",
        words: "sales revenue roas roi numbers report analytics channels campaigns best sellers attribution",
        label: "Performance",
        icon: ChartLine,
      },
      {
        to: "journeys",
        words: "funnel drop off conversion rate steps leave abandon",
        label: "Journeys",
        icon: Waypoints,
      },
      {
        to: "landing",
        words: "lp microsite unbounce instapage leadpages webflow page builder campaign conversion rate cost per lead",
        label: "Landing pages",
        icon: LayoutTemplate,
      },
    ],
  },
  {
    label: "Who they are",
    items: [
      {
        to: "leads",
        words: "enquiries inquiries inbox qualified quote pipeline won lost sales crm mark",
        label: "Leads",
        icon: Inbox,
        leads: true,
      },
      { to: "profiles", words: "customers users contacts visitors profiles buyers", label: "People", icon: UserRound },
      {
        to: "companies",
        words: "accounts business b2b wholesale",
        label: "Companies",
        icon: Building2,
        companies: true,
      },
      {
        to: "matching",
        words: "duplicates merge join split identity resolution stitching dedupe same person",
        label: "Matching",
        icon: Merge,
      },
      { to: "audiences", words: "segments lists retargeting lookalike", label: "Audiences", icon: Users },
    ],
  },
  {
    label: "What comes in",
    items: [
      {
        to: "tracking",
        words: "events plan tag codeless pixel gtm conversions setup",
        label: "Tracking",
        icon: ListChecks,
      },
      { to: "links", words: "utm qr code url tag", label: "Campaign links", icon: Link2 },
      { to: "offline", words: "store phone pos till import upload refunds", label: "Offline sales", icon: Store },
      {
        to: "spend",
        words: "spend budget roas facebook meta google linkedin tiktok bing",
        label: "Ad costs",
        icon: Megaphone,
      },
    ],
  },
  {
    label: "Where it goes",
    items: [
      { to: "flow", words: "routing events tools delivery map sent", label: "What goes where", icon: Split },
      {
        to: "destinations",
        words: "tools pixel capi integrations meta google ads ga4 klaviyo connect",
        label: "Destinations",
        icon: Send,
      },
    ],
  },
  {
    label: "Set up and check",
    folded: true,
    items: [
      {
        to: "sources",
        words: "website app crm shopify stripe hubspot connect tag snippet",
        label: "Sources",
        icon: Cable,
      },
      { to: "consent", words: "cookies banner gdpr privacy cmp purposes", label: "Consent", icon: ShieldCheck },
      { to: "events", words: "debug stream log raw activity watch", label: "Live events", icon: Activity },
      { to: "health", words: "alerts errors failed status problems", label: "Health", icon: HeartPulse },
      { to: "history", words: "versions undo rollback audit who changed", label: "History", icon: History },
      {
        to: "privacy",
        words: "gdpr delete erase export data request",
        label: "Privacy",
        icon: Fingerprint,
        roles: ["owner", "privacy"],
      },
      {
        to: "settings",
        words: "currency money team members people api keys workspace name",
        label: "Settings",
        icon: Settings,
      },
    ],
  },
];

// The pages this person has in this workspace.
export const pagesOf = (ws: Workspace, items: Item[]) =>
  items.filter(
    (n) =>
      (ws.role !== "reports" || REPORT_PAGES.includes(n.to)) &&
      (!n.roles || n.roles.includes(ws.role)) &&
      (!n.companies || ws.buyers !== "people") &&
      (!n.leads || ws.kind !== "shop"),
  );
