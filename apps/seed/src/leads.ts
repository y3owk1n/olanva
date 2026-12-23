import { createHash, randomUUID } from "node:crypto";
import { answerConsent, fromBackend, fromBrowser, type Action, type Browser, type Ctx } from "./collector.ts";
import { FIRST, LAST } from "./names.ts";
import { chance, pick, rand } from "./random.ts";
import { call, DAY, run, site, start } from "./stage.ts";

type Person = { first: string; last: string; email: string; userId: string; traits: Record<string, string> };
// Where a visitor comes from, how many come that way, and how often one is worth talking to.
type From = {
  share: number;
  good: number;
  page: { url: string; referrer?: string };
  campaign?: { source: string; medium: string; name: string };
};
// How someone sells through leads: who comes and from where, what they read, and what happens once they ask.
type Selling = {
  from: From[];
  // The ways back, for someone who has been before.
  back: number[];
  // The site's address, and whether each page has one of its own.
  at: string;
  own?: true;
  first: string[];
  pages: string[];
  form: string;
  // What they say when asked how they heard.
  heard: string[];
  who(i: number): Person;
  // A share of them write on WhatsApp and never fill the form in.
  chats?: number;
  after(p: Person, i: number, from: From, later: Later): void;
};
// Does something some days after they asked, by the event that said so.
type Later = (days: number, run: (c: Ctx, lead: string) => Promise<unknown>) => void;

const person = () => ({ first: pick(FIRST), last: pick(LAST) });
const idOf = (kind: string, email: string) =>
  `${kind}_${createHash("sha256").update(email).digest("hex").slice(0, 10)}`;

const COMPANIES = [
  "Alder Freight",
  "Brightwater Health",
  "Cobalt Foods",
  "Dune Robotics",
  "Eastgate Bank",
  "Fernway Schools",
  "Granite Insurance",
  "Harbor Hotels",
  "Ironbark Energy",
  "Juniper Labs",
  "Kestrel Air",
  "Lakeshore Clinics",
  "Marlow Retail",
  "Nimbus Legal",
  "Oakline Homes",
  "Pinnacle Steel",
  "Quarry Media",
  "Ridgeway Motors",
  "Saltbox Studio",
  "Tidewater Ports",
  "Umber Textiles",
  "Vantage Dental",
  "Westfield Grain",
  "Yarrow Pharma",
];

// A company that sells to companies. Its CRM says what became of each lead.
export const TO_COMPANIES: Selling = {
  from: [
    {
      share: 0.26,
      good: 0.5,
      page: { url: "?utm_source=linkedin&utm_medium=paid_social&utm_campaign=ops-leaders" },
      campaign: { source: "linkedin", medium: "paid_social", name: "ops-leaders" },
    },
    {
      share: 0.24,
      good: 0.14,
      page: { url: "?utm_source=google&utm_medium=cpc&utm_campaign=workflow-software" },
      campaign: { source: "google", medium: "cpc", name: "workflow-software" },
    },
    {
      share: 0.14,
      good: 0.62,
      page: { url: "?utm_source=webinar&utm_medium=email&utm_campaign=audit-ready" },
      campaign: { source: "webinar", medium: "email", name: "audit-ready" },
    },
    { share: 0.18, good: 0.34, page: { url: "", referrer: "https://www.google.com/" } },
    { share: 0.06, good: 0.4, page: { url: "", referrer: "https://chatgpt.com/" } },
    { share: 0.12, good: 0.3, page: { url: "" } },
  ],
  back: [2, 5, 5],
  at: `${site}/company`,
  own: true,
  first: ["Home", "Customer stories", "Product tour"],
  pages: ["Home", "Pricing", "Customer stories", "Product tour", "Book a demo"],
  form: "Book a demo",
  heard: ["A colleague", "LinkedIn", "Google", "A webinar", "A colleague", "A podcast"],
  who(i) {
    const { first, last } = person();
    const company = COMPANIES[Math.floor(rand() ** 1.6 * COMPANIES.length)]!;
    const email = `${first}.${last}${i}@${company.toLowerCase().replace(/[^a-z]/g, "")}.example`.toLowerCase();
    return { first, last, email, userId: idOf("con", email), traits: { company } };
  },
  after(p, i, from, later) {
    const crm = (days: number, event: string, properties: object) =>
      later(days, (c) =>
        fromBackend(c, {
          type: "track",
          event,
          userId: p.userId,
          context: { traits: { email: p.email } },
          properties,
        }),
      );
    if (!chance(from.good + 0.15)) return;
    const q = 1 + rand() * 6;
    crm(q, "Lead Qualified", { stage: "salesqualifiedlead" });
    if (chance(from.good))
      crm(q + 6 + rand() * 20, "Deal Won", {
        deal_id: `D-${1000 + i}`,
        value: 1000 * (3 + Math.floor(rand() ** 2 * 45)),
        currency: "USD",
      });
  },
};

// A swimming school that sells to people. It has no CRM, so someone marks each lead under Leads.
export const TO_PEOPLE: Selling = {
  from: [
    {
      share: 0.3,
      good: 0.42,
      page: { url: "?utm_source=instagram&utm_medium=paid_social&utm_campaign=learn-to-swim" },
      campaign: { source: "instagram", medium: "paid_social", name: "learn-to-swim" },
    },
    {
      share: 0.26,
      good: 0.6,
      page: { url: "?utm_source=google&utm_medium=cpc&utm_campaign=swimming-lessons" },
      campaign: { source: "google", medium: "cpc", name: "swimming-lessons" },
    },
    {
      share: 0.1,
      good: 0.7,
      page: { url: "?utm_source=leaflet&utm_medium=qr&utm_campaign=library-leaflet" },
      campaign: { source: "leaflet", medium: "qr", name: "library-leaflet" },
    },
    { share: 0.2, good: 0.5, page: { url: "", referrer: "https://www.google.com/" } },
    { share: 0.14, good: 0.55, page: { url: "" } },
  ],
  back: [3, 4, 4],
  at: `${site}/school`,
  own: true,
  first: ["Home", "Classes"],
  pages: ["Home", "Classes", "Prices", "Free lesson"],
  form: "Free lesson",
  heard: ["A friend", "Instagram or Facebook", "The library", "Google", "A friend", "Our child's school"],
  chats: 0.3,
  who(i) {
    const { first, last } = person();
    const email = `${first}.${last}${i}@mail.example`.toLowerCase();
    const phone = `+4420794${String(60000 + (i % 40000)).padStart(5, "0")}`;
    return { first, last, email, userId: idOf("student", email), traits: { phone } };
  },
  after(_, __, from, later) {
    const mark = (days: number, to: object) =>
      later(days, (_c, lead) => call("POST", `/leads/${encodeURIComponent(lead)}`, to));
    const good = chance(from.good + 0.2);
    // The newest are still to be looked at.
    if (chance(0.9)) mark(1 + rand() * 4, { status: good ? "good" : "bad" });
    if (good && chance(from.good + 0.15))
      mark(7 + rand() * 14, { status: "won", value: pick([180, 180, 180, 480]), currency: "GBP" });
  },
};

const CODE = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
const slug = (title: string) => title.toLowerCase().replace(/ /g, "-");

// They look around for weeks. Some ask, and what happens next is up to who sells.
export function makeLeads(days: number, s: Selling) {
  const out: { actions: Action[] }[] = [];
  for (let n = 0; n < days * 5; n++) {
    const i = run + n;
    const who = s.who(i);
    let at = rand();
    const from = s.from.find((f) => (at -= f.share) < 0) ?? s.from.at(-1)!;
    const purposes = chance(0.8) ? ["analytics", "marketing"] : ["analytics"];
    const actions: Action[] = [];
    let browser: Browser | undefined;
    let asked = false;
    let d = Math.floor(rand() * days);
    const visits = 1 + Math.floor(rand() ** 2 * 5);
    for (let v = 0; v < visits && d < days; v++) {
      const t0 = start + d * DAY + (8 + Math.floor(rand() * 10)) * 3_600_000 + Math.floor(rand() * 3_600_000);
      const steps: ((c: Ctx) => Promise<void>)[] = [];
      const landing = v === 0 ? from : s.from[pick(s.back)]!;
      const page = (title?: string) => ({
        url: `${s.at}${s.own && title && title !== "Home" ? `/${slug(title)}` : ""}${landing.page.url}`,
        ...(landing.page.referrer && { referrer: landing.page.referrer }),
      });
      const send = (event: Record<string, unknown>, title?: string) => async (c: Ctx) => {
        await fromBrowser(c, browser!, {
          ...event,
          anonymousId: browser!.anonymousId,
          context: {
            consent: browser!.consent,
            ...(landing.campaign && { campaign: landing.campaign }),
            page: page(title),
          },
        });
      };
      if (v === 0)
        steps.push(async (c) => {
          browser = await answerConsent(c, purposes);
        });
      for (const title of [
        v === 0 ? pick(s.first) : pick(s.pages),
        ...Array.from({ length: Math.floor(rand() * 4) }, () => pick(s.pages)),
      ])
        steps.push(send({ type: "page", name: title, properties: { title, path: `/${slug(title)}` } }, title));
      if (!asked && chance(0.16 + v * 0.12)) {
        asked = true;
        let lead = "";
        const later: Later = (after, does) => {
          const when = t0 + after * DAY;
          if (when < start + days * DAY) actions.push({ at: when, run: async (c) => void (await does(c, lead)) });
        };
        const traits = { email: who.email, first_name: who.first, last_name: who.last, ...who.traits };
        if (s.chats && chance(s.chats)) {
          // The message ends with a code, and whoever reads it types that in.
          const code = Array.from({ length: 5 }, () => CODE[Math.floor(rand() * CODE.length)]).join("");
          steps.push(send({ type: "track", event: "WhatsApp Opened", properties: { code } }));
          later(1, async () => {
            const made = await call<{ eventId: string }>("POST", "/leads/from-chat", {
              code,
              name: `${who.first} ${who.last}`,
              phone: who.traits["phone"],
            });
            lead = made.eventId;
          });
          s.after(who, i, from, (after, does) => later(after + 1.5, does));
        } else {
          steps.push(async (c) => {
            await send({ type: "identify", userId: who.userId, traits })(c);
            lead = randomUUID();
            await send({
              type: "track",
              event: "Lead Created",
              messageId: lead,
              userId: who.userId,
              properties: { form: s.form },
            })(c);
            // Some say how they heard, which their clicks don't always agree with (B347).
            if (i % 5 < 2)
              await send({
                type: "track",
                event: "Heard About Us",
                properties: { answer: s.heard[i % s.heard.length], of: lead },
              })(c);
          });
          s.after(who, i, from, later);
        }
      }
      steps.forEach((does, k) => actions.push({ at: t0 + k * 50_000, run: does }));
      d += 2 + Math.floor(rand() * 11);
    }
    out.push({ actions });
  }
  return out;
}
