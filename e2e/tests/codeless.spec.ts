import { randomBytes } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { sql } from "drizzle-orm";
import { asSystem, drafts, hashSecret, members, sources, taggerSessions } from "@olanva/db";
import { seedConfig } from "@olanva/testkit";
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

const publish = (body: object) =>
  seedConfig(site.t.db, site.workspaceId, ++version, { v: 1, ...body }, new Date(Date.now() - 1000));
const page_ = (path: string, html: string) =>
  site.files.set(path, {
    type: "text/html",
    body: `<!doctype html><title>Shop</title>${html}${snippet(site.writeKey)}`,
  });

// Every body the page posts through the own-origin path, and the events among them.
function watch(page: Page) {
  const bodies: string[] = [];
  const events: any[] = [];
  page.on("request", (r) => {
    if (!r.url().includes("/_e/v1/")) return;
    const raw = r.postData() ?? "";
    bodies.push(raw);
    if (r.url().endsWith("/v1/batch") && raw) events.push(...(JSON.parse(raw).batch as unknown[]));
  });
  const byRule = (rule: string) => events.filter((e) => e.context?.rule === rule);
  return { bodies, events, byRule };
}

const granted = { consent: { purposes: ["analytics"], adapter: { adapter: "none", granted: ["analytics"] } } };

test("B160 rules on a URL, a click, a form submit and an element coming into view emit their planned event once per match with extracted properties", async ({
  page,
}) => {
  await publish({
    ...granted,
    rules: {
      viewed: {
        event: "Product Viewed",
        trigger: { on: "page", url: { path: { op: "equals", value: "/product" } } },
        properties: {
          name: { from: "text", selector: ".product-name" },
          price: { from: "text", selector: ".price", number: true },
          campaign: { from: "query", param: "utm_campaign" },
        },
      },
      added: {
        event: "Product Added",
        trigger: { on: "click", selector: ".add" },
        properties: {
          sku: { from: "attribute", name: "data-sku" },
          label: { from: "text" },
          path: { from: "url", part: "path" },
        },
      },
      joined: {
        event: "Signed Up",
        trigger: { on: "submit", selector: "#news" },
        properties: { placement: { from: "constant", value: "footer" } },
      },
      reviews: {
        event: "Reviews Seen",
        trigger: { on: "visible", selector: "#reviews" },
        properties: { count: { from: "attribute", name: "data-count", number: true } },
      },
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
  expect(w.byRule("viewed")[0]).toMatchObject({
    type: "track",
    event: "Product Viewed",
    properties: { name: "Blue Mug", price: 12.5, campaign: "winter" },
  });
  expect(w.byRule("added")[0]).toMatchObject({
    event: "Product Added",
    properties: { sku: "MUG-1", label: "Add to cart", path: "/product" },
  });
  expect(w.byRule("joined")).toEqual([
    expect.objectContaining({ event: "Signed Up", properties: { placement: "footer" } }),
  ]);
  expect(w.byRule("reviews")[0]).toMatchObject({ event: "Reviews Seen", properties: { count: 14 } });
  expect(w.byRule("elsewhere")).toEqual([]);
});

test("B329 a rule for one of several sites counts nothing on the others", async ({ page }) => {
  const thanks = (host: string) => ({
    event: "Lead Created",
    trigger: { on: "page", url: { host, path: { op: "equals", value: "/thanks" } } },
    properties: {},
  });
  await publish({ ...granted, rules: { here: thanks("127.0.0.1"), there: thanks("lp.example") } });
  page_("/thanks", "<h1>Thanks</h1>");
  const w = watch(page);
  await page.goto(`${site.origin}/thanks`);
  await expect.poll(() => w.byRule("here").length, { timeout: 10_000 }).toBe(1);
  expect(w.byRule("there")).toEqual([]);
});

test("B160 a page rule reads the page once it has loaded: with the tag in the head, and after a route change", async ({
  page,
}) => {
  const name = { from: "text", selector: "h1" };
  await publish({
    ...granted,
    rules: {
      head: {
        event: "Product Viewed",
        trigger: { on: "page", url: { path: { op: "equals", value: "/head" } } },
        properties: { name },
      },
      spa: {
        event: "Product Viewed",
        trigger: { on: "page", url: { path: { op: "prefix", value: "/spa/" } } },
        properties: { name, path: { from: "url", part: "path" } },
      },
    },
  });
  // Loaded without async in the head, so it runs before the body is parsed.
  site.files.set("/head", {
    type: "text/html",
    // A router's start-up call that keeps the address, before the body is parsed.
    body: `<!doctype html><head><title>Shop</title><script src="/_e/v1/sdk.js?k=${encodeURIComponent(site.writeKey)}"></script><script src="/router.js"></script></head><body><h1>Head Mug</h1></body>`,
  });
  site.files.set("/router.js", { type: "text/javascript", body: "history.replaceState({}, '', location.href);" });
  // A single page app: the next route's heading renders a moment after the URL changes, with a same-address call between.
  page_(
    "/spa/1",
    `<h1>First Mug</h1><button id="next">Next</button>
<script>document.getElementById("next").onclick = () => { history.pushState({}, "", "/spa/2"); history.replaceState({ ready: false }, "", "/spa/2"); setTimeout(() => { document.querySelector("h1").textContent = "Second Mug"; }, 60); };</script>`,
  );
  const w = watch(page);
  await page.goto(`${site.origin}/head`);
  await expect.poll(() => w.byRule("head").length, { timeout: 10_000 }).toBe(1);
  expect(w.byRule("head")[0].properties).toEqual({ name: "Head Mug" });

  await page.goto(`${site.origin}/spa/1`);
  await page.waitForFunction(() => !Array.isArray((window as unknown as { olanva: unknown }).olanva));
  await page.locator("#next").click();
  await expect.poll(() => w.byRule("spa").length, { timeout: 10_000 }).toBe(2);
  expect(w.byRule("spa").map((e) => e.properties)).toEqual([
    { name: "First Mug", path: "/spa/1" },
    { name: "Second Mug", path: "/spa/2" },
  ]);
  // Brought back by the back button, a thank you page is no second sale.
  await page.evaluate(() => {
    dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
  });
  await page.waitForTimeout(3000);
  expect(w.byRule("spa")).toHaveLength(2);
});

test("B160 a page rule still counts the view when the visitor leaves a page that never settles", async ({ page }) => {
  await publish({
    ...granted,
    rules: {
      busy: {
        event: "Product Viewed",
        trigger: { on: "page", url: { path: { op: "equals", value: "/busy" } } },
        properties: { name: { from: "text", selector: "h1" } },
      },
    },
  });
  page_(
    "/busy",
    `<h1>Busy Mug</h1><p id="tick"></p><script>setInterval(() => { document.getElementById("tick").textContent = String(Date.now()); }, 50);</script>`,
  );
  // Without the tag, so nothing there can send what this page left behind.
  site.files.set("/after", { type: "text/html", body: "<!doctype html><h1>After</h1>" });
  await page.goto(`${site.origin}/busy`);
  await page.waitForFunction(() => !Array.isArray((window as unknown as { olanva: unknown }).olanva));
  await page.waitForTimeout(300);
  await page.goto(`${site.origin}/after`);
  const stored = () =>
    asSystem(site.t.db, (tx) =>
      tx.execute<{ body: any }>(sql`select body from ingest_queue where body->'context'->>'rule' = 'busy'`),
    ).then((r) => r.rows.map((x) => x.body));
  await expect.poll(async () => (await stored()).length, { timeout: 10_000 }).toBe(1);
  expect((await stored())[0].properties).toEqual({ name: "Busy Mug" });
});

test("B161 a rule never reads what a visitor types or chooses, and its one identify field is read only on submit with the identity purpose granted", async ({
  page,
  browser,
}) => {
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
    pay: {
      event: "Lead Created",
      trigger: { on: "submit", selector: "#pay", identify: { field: "card", kind: "phone" } },
    },
    paynow: {
      event: "Lead Created",
      trigger: { on: "submit", selector: "#paynow", identify: { field: "cc", kind: "phone" } },
    },
    amex: {
      event: "Lead Created",
      trigger: { on: "submit", selector: "#amex", identify: { field: "num", kind: "phone" } },
    },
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
<form id="amex" onsubmit="return false"><input name="num" type="tel"><button>Pay by Amex</button></form>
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
  expect(w.events.filter((e) => e.type === "identify")).toEqual([
    expect.objectContaining({ traits: { email: "ann@shop.example" } }),
  ]);
  await page.locator("[name=card]").fill("4242 4242 4242 4242");
  await page.getByRole("button", { name: "Pay", exact: true }).click();
  await page.locator("[name=cc]").fill("4242 4242 42");
  await page.getByRole("button", { name: "Pay now" }).click();
  // A 15-digit card number fits a phone's length but passes the card check digit.
  await page.locator("[name=num]").fill("3782 822463 10005");
  await page.getByRole("button", { name: "Pay by Amex" }).click();
  await expect
    .poll(() => w.byRule("pay").length + w.byRule("paynow").length + w.byRule("amex").length, { timeout: 10_000 })
    .toBe(3);
  expect(w.events.filter((e) => e.type === "identify")).toHaveLength(1);
  for (const typed of ["typed-card", "typed-note", "plan gold", "typed-code", "4242", "3782"])
    expect(w.bodies.join("\n")).not.toContain(typed);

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

test("B165 a dataLayer push whose event matches a rule emits the mapped event, for pushes before and after the SDK loads", async ({
  page,
}) => {
  await publish({
    ...granted,
    rules: {
      bought: {
        event: "Order Completed",
        trigger: { on: "dataLayer", event: "purchase" },
        properties: {
          revenue: { from: "dataLayer", key: "ecommerce.value" },
          currency: { from: "dataLayer", key: "ecommerce.currency" },
        },
      },
    },
  });
  page_(
    "/thanks",
    `<script>window.dataLayer = [{ event: "purchase", ecommerce: { value: 42, currency: "USD" } }, { event: "gtm.js" }];</script>`,
  );
  const w = watch(page);
  await page.goto(`${site.origin}/thanks`);
  await page.waitForFunction(() => !Array.isArray((window as unknown as { olanva: unknown }).olanva));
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

// A tagger link as the console makes it (the route is tested in the api), for a marketer of the site's workspace.
async function taggerLink(mode: "test" | "tag", path: string, draft: object, expiresIn = 10 * 60_000, event?: string) {
  const token = randomBytes(24).toString("base64url");
  await asSystem(site.t.db, async (tx) => {
    await tx.execute(
      sql`insert into auth."user" (id, name, email, "emailVerified") values ('mia', 'Mia', 'mia@shop.example', true) on conflict do nothing`,
    );
    await tx
      .insert(members)
      .values({ workspaceId: site.workspaceId, userId: "mia", role: "marketer" })
      .onConflictDoNothing();
    await tx
      .insert(drafts)
      .values({
        workspaceId: site.workspaceId,
        baseVersion: version,
        body: { v: 1, ...draft },
        updatedBy: "mia",
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({ target: drafts.workspaceId, set: { body: { v: 1, ...draft } } });
    await tx.insert(taggerSessions).values({
      ...(event && { event }),
      workspaceId: site.workspaceId,
      userId: "mia",
      sourceId: site.sourceId,
      origin: site.origin,
      mode,
      tokenHash: hashSecret(token),
      consoleUrl: `${site.origin}/console`,
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + expiresIn),
    });
  });
  return `${site.origin}${path}#ol-tagger=${token}`;
}
// Calls that send something: events, consent, receipts.
const sending = (page: Page) => {
  const sent: string[] = [];
  page.on("request", (r) => {
    if (/\/_e\/v1\/(batch|b|t|i|p|consent|receipts)$/.test(new URL(r.url()).pathname)) sent.push(r.url());
  });
  return sent;
};

const shopPage = `<h1 class="product-name">Blue Mug</h1><span class="price">$12.50</span>
<button class="add" data-sku="MUG-1">Add to cart</button><div id="mount"></div>`;
// The site's own call, on the snippet's stub or the client.
const siteTracks = (page: Page) =>
  page.evaluate(() => (window as unknown as { olanva: { track(e: string): void } }).olanva.track("Site Own Event"));

test("B163 test on URL shows which draft rules match which elements and what they would send, and sends nothing", async ({
  page,
}) => {
  await publish({
    ...granted,
    rules: { live: { event: "Product Added", trigger: { on: "click", selector: ".add" } } },
  });
  page_("/tagger-shop", shopPage);
  const url = await taggerLink("test", "/tagger-shop", {
    ...granted,
    plan: { "Product Added": {}, "Product Viewed": {}, "Reviews Seen": {}, "Order Completed": {} },
    rules: {
      added: {
        event: "Product Added",
        trigger: { on: "click", selector: ".add" },
        properties: { sku: { from: "attribute", name: "data-sku" } },
        enabled: true,
      },
      viewed: {
        event: "Product Viewed",
        trigger: { on: "page", url: { path: { op: "equals", value: "/tagger-shop" } } },
        properties: { name: { from: "text", selector: "h1" } },
        enabled: true,
      },
      reviews: {
        event: "Reviews Seen",
        trigger: { on: "visible", selector: "#reviews" },
        properties: {},
        enabled: true,
      },
      bought: {
        event: "Order Completed",
        trigger: { on: "dataLayer", event: "purchase" },
        properties: {},
        enabled: true,
      },
    },
  });
  const sent = sending(page);
  await page.goto(url);
  // The token leaves the address bar at once.
  await expect.poll(() => page.url()).toBe(`${site.origin}/tagger-shop`);
  const panel = page.getByRole("region", { name: "Olanva try it here" });
  const rule = (id: string) =>
    panel
      .getByRole("list", { name: "Rules" })
      .getByRole("listitem")
      .filter({ hasText: `${id} sends` });
  await expect(rule("added")).toContainText("Matches 1 element");
  await expect(rule("viewed")).toContainText("Matches this page");
  await expect(rule("reviews")).toContainText("No element on this page matches");
  await expect(rule("bought")).toContainText("Waits for the dataLayer event purchase");
  // Elements the page adds later are matched too.
  await page.evaluate(() => (document.getElementById("mount")!.innerHTML = '<section id="reviews">Reviews</section>'));
  await expect(rule("reviews")).toContainText("Matches 1 element");

  const would = panel.getByRole("list", { name: "Would send" });
  await expect(would).toContainText("Product Viewed from viewed");
  await expect(would).toContainText('name "Blue Mug"');
  await page.locator(".add").click();
  await expect(would).toContainText("Product Added from added");
  await expect(would).toContainText('sku "MUG-1"');

  // Still a dry run after a reload, from this tab's session.
  await page.reload();
  await expect(rule("added")).toContainText("Matches 1 element");
  await page.locator(".add").click();
  await siteTracks(page);
  await page.waitForTimeout(2500);
  expect(sent).toEqual([]);

  // Closed, the site's script runs as it does for visitors, published rules included.
  await panel.getByRole("button", { name: "Close" }).click();
  await page.waitForFunction(() => !Array.isArray((window as unknown as { olanva: unknown }).olanva));
  await expect(page.getByRole("region", { name: "Olanva try it here" })).toHaveCount(0);
  await page.locator(".add").click();
  await expect.poll(() => sent.some((u) => u.endsWith("/v1/batch")), { timeout: 10_000 }).toBe(true);
});

test("B167 an expired or made-up tagger link opens nothing, and the visit is tracked as usual", async ({ page }) => {
  await publish(granted);
  page_("/tagger-late", shopPage);
  const expired = await taggerLink("tag", "/tagger-late", { ...granted, plan: { "Product Added": {} } }, -1000);
  for (const url of [expired, `${site.origin}/tagger-late#ol-tagger=made-up-by-anyone`]) {
    await page.goto("about:blank");
    const sent = sending(page);
    await page.goto(url);
    await siteTracks(page);
    await expect.poll(() => sent.some((u) => u.endsWith("/v1/batch")), { timeout: 10_000 }).toBe(true);
    await expect(page.locator("olanva-tagger")).toHaveCount(0);
    expect(page.url()).toBe(`${site.origin}/tagger-late`);
  }
});

test("B167 the tagger picks elements on a strict CSP page, refuses form fields, warns on generated names, and hands only the rule to the console", async ({
  page,
}) => {
  await publish(granted);
  site.files.set("/tagger-strict", {
    type: "text/html",
    headers: { "content-security-policy": "default-src 'self'; script-src 'self'; style-src 'self'" },
    body: `<!doctype html><title>Shop</title><script src="/_e/v1/sdk.js?k=${encodeURIComponent(site.writeKey)}"></script>
<main><h1 class="product-name">Blue Mug</h1><span class="price">$12.50</span>
<button class="css-1x2y3z" data-track="add">Add to cart</button><button class="Button_root__3xYz1">Wishlist</button>
<div class="card"><button class="btn">Buy</button></div><div class="card"><button class="btn">Buy</button></div><button class="btn">Sign in</button>
<a href="/elsewhere" class="go">Leave</a>
<form id="lead"><input name="email" type="email"><button>Join</button></form></main>`,
  });
  site.files.set(`/console/w/${site.workspaceId}/tracking`, {
    type: "text/html",
    body: "<!doctype html><title>Console</title>",
  });
  const url = await taggerLink(
    "tag",
    "/tagger-strict",
    { ...granted, plan: { "Lead Created": {}, "Product Added": {}, "Zebra Seen": {} } },
    undefined,
    "Product Added",
  );
  const csp: string[] = [];
  page.on("console", (m) => /Content.Security.Policy|CSP/i.test(m.text()) && csp.push(m.text()));
  const sent = sending(page);
  await page.goto(url);
  const panel = page.getByRole("region", { name: "Olanva track product added" });
  const pick = async (target: string) => {
    await panel.getByRole("button", { name: /Start picking|Pick again/ }).click();
    await page.locator(target).click();
  };
  // Picking a link does not follow it.
  await pick("a.go");
  await expect(page).toHaveURL(`${site.origin}/tagger-strict`);
  await pick("button[data-track=add]");
  // The event chosen in the console is picked already (B261).
  await expect(panel.getByLabel("Track it as")).toHaveValue("Product Added");
  await expect(panel.getByLabel("Element")).toHaveValue('button[data-track="add"]');
  await expect(panel.getByText("Matches only this one on the page.")).toBeVisible();
  await expect(panel.getByText(/may stop working when the site is rebuilt/)).toHaveCount(0);

  // A look shared with another button doesn't count that one, and all that would count are outlined.
  await pick(".btn >> nth=0");
  await expect(panel.getByLabel("Element")).toHaveValue(".card button.btn");
  await expect(panel.getByText("Matches 2 on this page. Each of them counts.")).toBeVisible();
  await expect(page.locator("olanva-tagger .box")).toHaveCount(2);

  await pick("button.Button_root__3xYz1");
  await expect(panel.getByLabel("Element")).toHaveValue("button.Button_root__3xYz1");
  await expect(panel.getByText(/may stop working when the site is rebuilt/)).toBeVisible();

  // A field picks its form, and what was typed stays on the page.
  await page.locator("[name=email]").fill("typed-secret@shop.example");
  await pick("[name=email]");
  await expect(panel.getByLabel("Element")).toHaveValue("#lead");
  await expect(panel.getByLabel("Count it when")).toHaveValue("submit");
  await panel.getByLabel("Track it as").selectOption("Lead Created");
  await panel.getByLabel("Remember them by the email they enter").check();
  await panel.getByRole("button", { name: "Add a detail" }).click();
  await page.locator(".price").click();
  await expect(panel.getByRole("list", { name: "Details" })).toContainText("price from the text of span.price");
  // What was chosen stays while a detail is picked.
  await expect(panel.getByLabel("Track it as")).toHaveValue("Lead Created");
  await panel.getByText("For developers").click();
  await panel.getByLabel("Rule name").fill("lead-form");

  const popup = page.waitForEvent("popup");
  await panel.getByRole("button", { name: "Finish in Olanva" }).click();
  const tab = await popup;
  await tab.waitForLoadState();
  const handed = new URL(tab.url());
  expect(handed.origin + handed.pathname).toBe(`${site.origin}/console/w/${site.workspaceId}/tracking`);
  const rule = JSON.parse(Buffer.from(handed.hash.replace("#rule=", ""), "base64url").toString());
  expect(rule).toEqual({
    id: "lead-form",
    rule: {
      event: "Lead Created",
      trigger: { on: "submit", selector: "#lead", identify: { field: "email", kind: "email" } },
      properties: { price: { from: "text", selector: "span.price", number: true } },
      enabled: true,
    },
  });
  expect(tab.url()).not.toContain("typed-secret");
  expect(sent).toEqual([]);
  expect(csp).toEqual([]);
});

test("B202 a form's hidden field named in a CRM source's settings carries the visitor's id on submit, only with the identity purpose granted", async ({
  browser,
}) => {
  await asSystem(site.t.db, (tx) =>
    tx.insert(sources).values({
      workspaceId: site.workspaceId,
      name: "crm",
      type: "connector",
      module: "hubspot",
      connection: "hubspot",
      settings: { visitorProperty: "ol_visitor" },
      writeKey: `wk_${randomBytes(9).toString("hex")}`,
      origins: [],
    }),
  );
  const sent: string[] = [];
  site.backend.set("/contact", async (req) => {
    sent.push(await req.text());
    return new Response("thanks");
  });
  page_(
    "/contact",
    `<form method="post" action="/contact"><input type="hidden" name="ol_visitor"><input type="text" name="ol_visitor" value="typed"><label>Email <input name="email"></label><button>Send</button></form>`,
  );
  const submit = async (purposes: string[]) => {
    await publish({
      consent: { purposes: ["analytics", "ads"], adapter: { adapter: "none", granted: purposes } },
      identity: { purpose: "ads", clickIds: { purpose: "ads" } },
    });
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    const w = watch(page);
    await page.goto(`${site.origin}/contact`);
    await page.evaluate(() => (window as any).olanva.track("Contact Viewed"));
    await expect.poll(() => w.events.length, { timeout: 10_000 }).toBeGreaterThan(0);
    await page.getByLabel("Email").fill("ann@shop.example");
    await page.getByRole("button", { name: "Send" }).click();
    await page.waitForURL(`${site.origin}/contact`);
    await expect.poll(() => sent.length).toBe(1);
    const form = new URLSearchParams(sent.pop());
    await ctx.close();
    return { form, anonymousId: w.events[0].anonymousId as string };
  };

  const granted = await submit(["analytics", "ads"]);
  expect(granted.form.getAll("ol_visitor")).toEqual([granted.anonymousId, "typed"]);
  const refused = await submit(["analytics"]);
  expect(refused.form.getAll("ol_visitor")).toEqual(["", "typed"]);
});
