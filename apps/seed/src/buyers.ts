import { createHash } from "node:crypto";
import { answerConsent, fromBackend, fromBrowser, type Action, type Browser, type Ctx } from "./collector.ts";
import { FIRST, LAST } from "./names.ts";
import { chance, pick, rand } from "./random.ts";
import { DAY, start } from "./stage.ts";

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
// Where a business visitor comes from, how many come, and how often one is worth talking to.
const B2B_FROM = [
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
] as const;
const B2B_PAGES = ["Home", "Pricing", "Integrations", "Customer stories", "Security", "Product tour", "Compare plans"];

// People at companies look around for weeks. Some ask for a demo, and the CRM takes it from there.
export function makeBuyers(days: number) {
  const out: { actions: Action[] }[] = [];
  for (let i = 0; i < days * 5; i++) {
    const name = { first: pick(FIRST), last: pick(LAST) };
    const company = COMPANIES[Math.floor(rand() ** 1.6 * COMPANIES.length)]!;
    const email =
      `${name.first}.${name.last}${i}@${company.toLowerCase().replace(/[^a-z]/g, "")}.example`.toLowerCase();
    const userId = `con_${createHash("sha256").update(email).digest("hex").slice(0, 10)}`;
    let at = rand();
    const from = B2B_FROM.find((f) => (at -= f.share) < 0) ?? B2B_FROM[5];
    const purposes = chance(0.8) ? ["analytics", "marketing"] : ["analytics"];
    const actions: Action[] = [];
    let browser: Browser | undefined;
    let asked = false;
    let d = Math.floor(rand() * days);
    const visits = 1 + Math.floor(rand() ** 2 * 5);
    for (let v = 0; v < visits && d < days; v++) {
      const t0 = start + d * DAY + (8 + Math.floor(rand() * 10)) * 3_600_000 + Math.floor(rand() * 3_600_000);
      const steps: ((c: Ctx) => Promise<void>)[] = [];
      const landing = v === 0 ? from : pick([B2B_FROM[2], B2B_FROM[5], B2B_FROM[5]]);
      const page = {
        url: `http://localhost:8070/${landing.page.url}`,
        ...("referrer" in landing.page && { referrer: landing.page.referrer }),
      };
      const send = (event: Record<string, unknown>) => async (c: Ctx) => {
        await fromBrowser(c, browser!, {
          ...event,
          anonymousId: browser!.anonymousId,
          context: { consent: browser!.consent, ...("campaign" in landing && { campaign: landing.campaign }), page },
        });
      };
      if (v === 0)
        steps.push(async (c) => {
          browser = await answerConsent(c, purposes);
        });
      for (const title of [
        v === 0 ? pick(["Home", "Customer stories", "Product tour"]) : pick(B2B_PAGES),
        ...Array.from({ length: Math.floor(rand() * 4) }, () => pick(B2B_PAGES)),
      ])
        steps.push(
          send({
            type: "page",
            name: title,
            properties: { title, path: `/${title.toLowerCase().replace(/ /g, "-")}` },
          }),
        );
      if (!asked && chance(0.16 + v * 0.12)) {
        asked = true;
        steps.push(async (c) => {
          await send({
            type: "identify",
            userId,
            traits: { email, first_name: name.first, last_name: name.last, company },
          })(c);
          await send({ type: "track", event: "Lead Created", userId, properties: { form: "Book a demo" } })(c);
        });
        // The CRM's own news, days and weeks later.
        const crm = (after: number, event: string, properties: object) => {
          const when = t0 + after * DAY;
          if (when < start + days * DAY)
            actions.push({
              at: when,
              run: (c) => fromBackend(c, { type: "track", event, userId, context: { traits: { email } }, properties }),
            });
        };
        if (chance(from.good + 0.15)) {
          const q = 1 + rand() * 6;
          crm(q, "Lead Qualified", { stage: "salesqualifiedlead" });
          if (chance(from.good))
            crm(q + 6 + rand() * 20, "Deal Won", {
              deal_id: `D-${1000 + i}`,
              value: 1000 * (3 + Math.floor(rand() ** 2 * 45)),
              currency: "USD",
            });
        }
      }
      steps.forEach((run, n) => actions.push({ at: t0 + n * 50_000, run }));
      d += 2 + Math.floor(rand() * 11);
    }
    out.push({ actions });
  }
  return out;
}
