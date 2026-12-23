import { createHash, randomUUID } from "node:crypto";
import { answerConsent, fromBackend, fromBrowser, type Action, type Browser, type Ctx } from "./collector.ts";
import { FIRST, LAST } from "./names.ts";
import { chance, pick, rand } from "./random.ts";
import { DAY, run, site, start } from "./stage.ts";

const PRODUCTS = [
  { id: "monstera", name: "Monstera", category: "plants", price: 42 },
  { id: "snake-plant", name: "Snake plant", category: "plants", price: 28 },
  { id: "fiddle-fig", name: "Fiddle leaf fig", category: "plants", price: 65 },
  { id: "pothos", name: "Golden pothos", category: "plants", price: 18 },
  { id: "ceramic-pot", name: "Ceramic pot", category: "pots", price: 24 },
  { id: "terracotta-set", name: "Terracotta set", category: "pots", price: 36 },
  { id: "watering-can", name: "Brass watering can", category: "tools", price: 31 },
  { id: "shears", name: "Pruning shears", category: "tools", price: 22 },
  { id: "potting-mix", name: "Potting mix", category: "care", price: 12 },
] as const;
const CAMPAIGNS = [
  { source: "instagram", medium: "social", name: "spring-repot" },
  { source: "google", medium: "cpc", name: "houseplants" },
  { source: "newsletter", medium: "email", name: "weekly-greens" },
  { source: "facebook", medium: "paid_social", name: "spring-greens" },
  { source: "google", medium: "cpc", name: "houseplants" },
] as const;

// Shoppers arrive more each week. Each picks a consent answer once, then visits a few times.
export function makeShoppers(days: number) {
  const out: { actions: Action[] }[] = [];
  for (let n = 0; n < days * 6; n++) {
    const i = run + n;
    const first = Math.floor(Math.sqrt(rand()) * days);
    const name = { first: pick(FIRST), last: pick(LAST) };
    const email = `${name.first}.${name.last}${i}@example.com`.toLowerCase();
    const userId = `cus_${createHash("sha256").update(email).digest("hex").slice(0, 10)}`;
    const purposes = chance(0.7) ? ["analytics", "marketing", "personalization"] : chance(0.65) ? ["analytics"] : [];
    const campaign = chance(0.5) ? pick(CAMPAIGNS) : undefined;
    const keen = rand();
    let browser: Browser | undefined;
    let known = false;
    const actions: Action[] = [];
    let d = first;
    for (let v = 0; d < days; v++) {
      const t0 = start + d * DAY + (8 + Math.floor(rand() * 15)) * 3_600_000 + Math.floor(rand() * 3_600_000);
      const steps: ((c: Ctx) => Promise<void>)[] = [];
      // Some come back by another campaign, so several channels have a part in a sale (B350).
      const from = v === 0 ? campaign : (i + v) % 3 === 0 ? CAMPAIGNS[(i + v) % CAMPAIGNS.length] : undefined;
      // With no analytics consent the SDK has no visitor id, only one for the page (D5).
      const pageId = randomUUID();
      const send = (event: Record<string, unknown>) => async (c: Ctx) => {
        await fromBrowser(c, browser!, {
          ...event,
          anonymousId: browser!.anonymousId ?? pageId,
          context: {
            consent: browser!.consent,
            ...(browser!.anonymousId ? {} : { ephemeral: true }),
            ...(from ? { campaign: from } : {}),
            page: { url: `${site}/` },
          },
        });
      };
      if (v === 0)
        steps.push(async (c) => {
          browser = await answerConsent(c, purposes);
        });
      steps.push(send({ type: "page", name: "Home", properties: { path: "/", title: "Fernhollow" } }));
      const seen = Array.from({ length: 1 + Math.floor(rand() * 4) }, () => pick(PRODUCTS));
      for (const p of seen) {
        // A few pages still send the price as text, which the plan flags.
        steps.push(
          send({
            type: "track",
            event: "Product Viewed",
            properties: { product_id: p.id, category: p.category, price: chance(0.04) ? `$${p.price}` : p.price },
          }),
        );
      }
      if (chance(0.05))
        steps.push(send({ type: "track", event: "Wishlist Added", properties: { product_id: seen[0]!.id } }));
      const cart = seen.filter(() => chance(0.25 + keen * 0.4));
      for (const p of cart)
        steps.push(
          send({
            type: "track",
            event: "Product Added",
            properties: { product_id: p.id, price: p.price, quantity: 1 },
          }),
        );
      const total = cart.reduce((s, p) => s + p.price, 0);
      if (cart.length && chance(0.45 + keen * 0.3)) {
        if (!known) {
          known = true;
          steps.push(async (c) => {
            await send({
              type: "identify",
              userId,
              traits: { email, first_name: name.first, last_name: name.last, newsletter: chance(0.5) },
            })(c);
            await send({ type: "track", event: "Signed Up", userId, properties: { method: "checkout" } })(c);
          });
        }
        steps.push(send({ type: "track", event: "Checkout Started", userId, properties: { value: total } }));
        if (chance(0.75)) {
          const category = cart.reduce(
            (a, p) =>
              cart.filter((x) => x.category === p.category).length >
              cart.filter((x) => x.category === a.category).length
                ? p
                : a,
            cart[0]!,
          ).category;
          steps.push(async (c) => {
            const order = {
              type: "track",
              event: "Order Completed",
              userId,
              messageId: randomUUID(),
              context: { traits: { email } },
              properties: {
                order_id: `FH-${10000 + i * 10 + v}`,
                value: total,
                currency: "USD",
                category,
                products: cart.map((p) => ({ product_id: p.id, price: p.price, quantity: 1 })),
              },
            };
            await fromBackend(c, order);
            // Some say how they heard, which their clicks don't always agree with (B347).
            if (i % 5 < 2)
              await send({
                type: "track",
                event: "Heard About Us",
                properties: {
                  answer: [
                    "A friend",
                    "Google",
                    "Instagram or Facebook",
                    "A podcast",
                    "YouTube",
                    "A friend",
                    "A podcast",
                  ][i % 7],
                  of: order.messageId,
                },
              })(c);
          });
        }
      }
      steps.forEach((run, n) => actions.push({ at: t0 + n * 40_000, run }));
      d += 2 + Math.floor(rand() * (6 + (1 - keen) * 20));
      if (chance(0.25)) break;
    }
    out.push({ actions });
  }
  return out;
}
