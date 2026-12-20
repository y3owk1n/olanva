import { expect, test, type Page } from "@playwright/test";
import { seedConfig } from "@fluxwren/testkit";
import { snippet } from "../fixtures/snippet.js";
import { startSite, type Site } from "../fixtures/site.js";

let site: Site;
let version = 0;
test.beforeAll(async () => {
  site = await startSite();
});
test.afterAll(async () => {
  await site.close();
});

const publish = (body: object) => seedConfig(site.t.db, site.workspaceId, ++version, { v: 1, ...body }, new Date(Date.now() - 1000));
const page_ = (path: string, html: string) => site.files.set(path, { type: "text/html", body: `<!doctype html><title>Shop</title>${html}${snippet(site.writeKey)}` });

// Every body the page posts through the own-origin path, and the events among them.
function watch(page: Page) {
  const bodies: string[] = [];
  const events: any[] = [];
  page.on("request", (r) => {
    if (!r.url().includes("/_e/v1/")) return;
    const raw = r.postData() ?? "";
    bodies.push(raw);
    if (r.url().endsWith("/v1/batch")) events.push(...(JSON.parse(raw).batch as unknown[]));
  });
  const byRule = (rule: string) => events.filter((e) => e.context?.rule === rule);
  return { bodies, events, byRule };
}

const granted = { consent: { purposes: ["analytics"], adapter: { adapter: "none", granted: ["analytics"] } } };

test("B160 rules on a URL, a click, a form submit and an element coming into view emit their planned event once per match with extracted properties", async ({ page }) => {
  await publish({
    ...granted,
    rules: {
      viewed: { event: "Product Viewed", trigger: { on: "page", url: { path: { op: "equals", value: "/product" } } }, properties: { name: { from: "text", selector: ".product-name" }, price: { from: "text", selector: ".price", number: true }, campaign: { from: "query", param: "utm_campaign" } } },
      added: { event: "Product Added", trigger: { on: "click", selector: ".add" }, properties: { sku: { from: "attribute", name: "data-sku" }, label: { from: "text" }, path: { from: "url", part: "path" } } },
      joined: { event: "Signed Up", trigger: { on: "submit", selector: "#news" }, properties: { placement: { from: "constant", value: "footer" } } },
      reviews: { event: "Reviews Seen", trigger: { on: "visible", selector: "#reviews" }, properties: { count: { from: "attribute", name: "data-count", number: true } } },
      elsewhere: { event: "Cart Viewed", trigger: { on: "page", url: { path: { op: "equals", value: "/cart" } } } },
    },
  });
  page_(
    "/product",
    `<h1 class="product-name">Blue  Mug</h1><span class="price">$12.50</span>
<button class="add" data-sku="MUG-1"><span>Add to cart</span></button>
<form id="news" onsubmit="return false"><button>Join</button></form>
<div style="height:3000px"></div><section id="reviews" data-count="14">Reviews</section>`,
  );
  const w = watch(page);
  await page.goto(`${site.origin}/product?utm_campaign=winter`);
  await page.locator(".add span").click();
  await page.locator(".add").click();
  await page.getByRole("button", { name: "Join" }).click();
  await page.locator("#reviews").scrollIntoViewIfNeeded();
  await page.evaluate(() => scrollTo(0, 0));
  await page.locator("#reviews").scrollIntoViewIfNeeded();

  await expect.poll(() => w.byRule("reviews").length, { timeout: 10_000 }).toBe(1);
  await expect.poll(() => w.byRule("added").length).toBe(2);
  expect(w.byRule("viewed")).toHaveLength(1);
  expect(w.byRule("viewed")[0]).toMatchObject({ type: "track", event: "Product Viewed", properties: { name: "Blue Mug", price: 12.5, campaign: "winter" } });
  expect(w.byRule("added")[0]).toMatchObject({ event: "Product Added", properties: { sku: "MUG-1", label: "Add to cart", path: "/product" } });
  expect(w.byRule("joined")).toEqual([expect.objectContaining({ event: "Signed Up", properties: { placement: "footer" } })]);
  expect(w.byRule("reviews")[0]).toMatchObject({ event: "Reviews Seen", properties: { count: 14 } });
  expect(w.byRule("elsewhere")).toEqual([]);
});

test("B160 a page rule reads the page once it has loaded: with the tag in the head, and after a route change", async ({ page }) => {
  const name = { from: "text", selector: "h1" };
  await publish({
    ...granted,
    rules: {
      head: { event: "Product Viewed", trigger: { on: "page", url: { path: { op: "equals", value: "/head" } } }, properties: { name } },
      spa: { event: "Product Viewed", trigger: { on: "page", url: { path: { op: "prefix", value: "/spa/" } } }, properties: { name, path: { from: "url", part: "path" } } },
    },
  });
  // Loaded without async in the head, so it runs before the body is parsed.
  site.files.set("/head", {
    type: "text/html",
    body: `<!doctype html><head><title>Shop</title><script src="/_e/v1/sdk.js?k=${encodeURIComponent(site.writeKey)}"></script></head><body><h1>Head Mug</h1></body>`,
  });
  // A single page app: the next route's heading renders a moment after the URL changes.
  page_(
    "/spa/1",
    `<h1>First Mug</h1><button id="next">Next</button>
<script>document.getElementById("next").onclick = () => { history.pushState({}, "", "/spa/2"); setTimeout(() => { document.querySelector("h1").textContent = "Second Mug"; }, 60); };</script>`,
  );
  const w = watch(page);
  await page.goto(`${site.origin}/head`);
  await expect.poll(() => w.byRule("head").length, { timeout: 10_000 }).toBe(1);
  expect(w.byRule("head")[0].properties).toEqual({ name: "Head Mug" });

  await page.goto(`${site.origin}/spa/1`);
  await page.waitForFunction(() => !Array.isArray((window as unknown as { fluxwren: unknown }).fluxwren));
  await page.locator("#next").click();
  await expect.poll(() => w.byRule("spa").length, { timeout: 10_000 }).toBe(2);
  expect(w.byRule("spa").map((e) => e.properties)).toEqual([
    { name: "First Mug", path: "/spa/1" },
    { name: "Second Mug", path: "/spa/2" },
  ]);
});

test("B161 a rule never reads what a visitor types or chooses, and its one identify field is read only on submit with the identity purpose granted", async ({ page, browser }) => {
  // Selectors that land on form fields without naming them, which only the SDK can catch.
  const rules = {
    lead: {
      event: "Lead Created",
      trigger: { on: "submit", selector: "#lead", identify: { field: "email", kind: "email" } },
      properties: {
        form: { from: "text" },
        code: { from: "attribute", name: "data-x", selector: "#lead [data-x]" },
        note: { from: "text", selector: "#lead [name=msg]" },
        card: { from: "text", selector: "#card" },
      },
    },
    // An identify field on a card number: too many digits for a phone, or marked as a card field.
    pay: { event: "Lead Created", trigger: { on: "submit", selector: "#pay", identify: { field: "card", kind: "phone" } } },
    paynow: { event: "Lead Created", trigger: { on: "submit", selector: "#paynow", identify: { field: "cc", kind: "phone" } } },
  };
  page_(
    "/lead",
    `<div id="card" contenteditable="true">x</div>
<form id="lead" onsubmit="return false">
<label>Email <input name="email" type="email"></label>
<textarea name="msg">default note</textarea>
<select name="plan"><option>plan basic</option><option>plan gold</option></select>
<input name="code" data-x="1" value="">
<button>Send</button></form>
<form id="pay" onsubmit="return false"><input name="card" type="text"><button>Pay</button></form>
<form id="paynow" onsubmit="return false"><input name="cc" type="tel" autocomplete="cc-number"><button>Pay now</button></form>
<script>document.querySelector("[name=code]").addEventListener("input", (e) => e.target.setAttribute("value", e.target.value));</script>`,
  );
  const fill = async (page: Page) => {
    await page.locator("#card").fill("typed-card");
    await page.locator("[name=email]").fill("ann@shop.example");
    await page.locator("[name=msg]").fill("typed-note");
    await page.locator("[name=plan]").selectOption("plan gold");
    await page.locator("[name=code]").fill("typed-code");
  };

  await publish({ ...granted, rules });
  const w = watch(page);
  await page.goto(`${site.origin}/lead`);
  await fill(page);
  await page.waitForTimeout(2500);
  expect(w.bodies.join("\n")).not.toContain("ann@shop.example");
  await page.getByRole("button", { name: "Send" }).click();
  await expect.poll(() => w.byRule("lead").length, { timeout: 10_000 }).toBe(1);
  expect(w.byRule("lead")[0].properties).toEqual({ form: "Email Send" });
  expect(w.events.filter((e) => e.type === "identify")).toEqual([expect.objectContaining({ traits: { email: "ann@shop.example" } })]);
  await page.locator("[name=card]").fill("4242 4242 4242 4242");
  await page.getByRole("button", { name: "Pay", exact: true }).click();
  await page.locator("[name=cc]").fill("4242 4242 42");
  await page.getByRole("button", { name: "Pay now" }).click();
  await expect.poll(() => w.byRule("pay").length + w.byRule("paynow").length, { timeout: 10_000 }).toBe(2);
  expect(w.events.filter((e) => e.type === "identify")).toHaveLength(1);
  for (const typed of ["typed-card", "typed-note", "plan gold", "typed-code", "4242"]) expect(w.bodies.join("\n")).not.toContain(typed);

  // Without the identity purpose the field is never read. A new visitor, so no cookie carries the old answer.
  await publish({ consent: { purposes: ["analytics"], adapter: { adapter: "none", granted: [] } }, rules });
  const other = await browser.newPage();
  const v = watch(other);
  await other.goto(`${site.origin}/lead`);
  await fill(other);
  await other.getByRole("button", { name: "Send" }).click();
  await expect.poll(() => v.byRule("lead").length, { timeout: 10_000 }).toBe(1);
  expect(v.events.filter((e) => e.type === "identify")).toEqual([]);
  expect(v.bodies.join("\n")).not.toContain("ann@shop.example");
  await other.close();
});

test("B165 a dataLayer push whose event matches a rule emits the mapped event, for pushes before and after the SDK loads", async ({ page }) => {
  await publish({
    ...granted,
    rules: { bought: { event: "Order Completed", trigger: { on: "dataLayer", event: "purchase" }, properties: { revenue: { from: "dataLayer", key: "ecommerce.value" }, currency: { from: "dataLayer", key: "ecommerce.currency" } } } },
  });
  page_("/thanks", `<script>window.dataLayer = [{ event: "purchase", ecommerce: { value: 42, currency: "USD" } }, { event: "gtm.js" }];</script>`);
  const w = watch(page);
  await page.goto(`${site.origin}/thanks`);
  await page.waitForFunction(() => !Array.isArray((window as unknown as { fluxwren: unknown }).fluxwren));
  const length = await page.evaluate(() => {
    const dl = (window as unknown as { dataLayer: unknown[] }).dataLayer;
    // gtag's arguments objects are not events.
    (function (..._: unknown[]) {
      dl.push(arguments);
    })("event", "purchase");
    return dl.push({ event: "purchase", ecommerce: { value: 7 } });
  });
  expect(length).toBe(4);
  await expect.poll(() => w.byRule("bought").length, { timeout: 10_000 }).toBe(2);
  expect(w.byRule("bought").map((e) => e.properties)).toEqual([
    { revenue: 42, currency: "USD" },
    { revenue: 7, currency: "USD" },
  ]);
});
