import { expect, test, type Page } from "@playwright/test";
import { sql } from "drizzle-orm";
import { asSystem, sourceDays, sources } from "@olanva/db";
import { seedConfig } from "@olanva/testkit";
import { snippet } from "../fixtures/snippet.js";
import { startSite, type Site } from "../fixtures/site.js";

let site: Site;
let version = 0;
test.beforeEach(async () => {
  site = await startSite();
  version = 0;
});
test.afterEach(async () => {
  await site.close();
});

const consent = (granted: string[]) => ({ consent: { purposes: ["analytics", "marketing"], adapter: { adapter: "none", granted } } });
const publish = (body: object) => seedConfig(site.t.db, site.workspaceId, ++version, { v: 1, ...body }, new Date(Date.now() - 1000));
const page_ = (path: string, html: string) => site.files.set(path, { type: "text/html", body: `<!doctype html><title>Shop</title>${html}${snippet(site.writeKey)}` });
const connect = async (module: string, settings: object = {}) =>
  (await asSystem(site.t.db, (tx) => tx.insert(sources).values({ workspaceId: site.workspaceId, name: module, type: "connector", writeKey: `wk_${module}`, origins: [], module, settings }).returning({ id: sources.id })))[0]!.id;

// Stands in for a vendor's embedded page, which posts what it is told once its button is clicked.
async function vendor(page: Page, url: string, ...posts: unknown[]) {
  await page.route(url, (r) => r.fulfill({ contentType: "text/html", body: `<button onclick='for (const m of ${JSON.stringify(posts).replaceAll("'", "&#39;")}) parent.postMessage(m, "*")'>Send</button>` }));
}

function sent(page: Page) {
  // By id, as a page left early may send one again.
  const events = new Map<string, any>();
  page.on("request", (r) => {
    if (r.url().endsWith("/v1/batch")) for (const e of JSON.parse(r.postData() ?? "{}").batch ?? []) events.set(e.messageId, e);
  });
  return (type: string, event?: string) => [...events.values()].filter((e) => e.type === type && (!event || e.event === event));
}
const send = (page: Page) => page.frameLocator("iframe").getByRole("button", { name: "Send" }).click();

test("B340 a booking or form from Calendly, Cal.com, Typeform or Tally counts once as the event picked for it, with the visit that brought it", async ({ page }) => {
  await publish(consent(["analytics"]));
  const calendly = await connect("calendly");
  await connect("calcom", { event: "Demo Booked", address: "cal.shop.example" });
  await connect("typeform", { form: "abc" });
  await connect("tally");
  const said = sent(page);
  const embed = (path: string, src: string) => page_(path, `<iframe src="${src}"></iframe>`);

  const booked = { event: "calendly.event_scheduled", payload: { event: { uri: "https://api.calendly.com/e/1" }, invitee: { uri: "https://api.calendly.com/i/1" } } };
  await vendor(page, "https://calendly.com/acme/30min*", { event: "calendly.event_type_viewed" }, booked, booked);
  embed("/calendly", "https://calendly.com/acme/30min?embed_type=Inline");
  await page.goto(`${site.origin}/calendly?utm_source=google&utm_medium=cpc`);
  await send(page);
  await expect.poll(() => said("track", "Lead Created").length, { timeout: 10_000 }).toBeGreaterThan(0);
  expect(said("track", "Lead Created")[0]).toMatchObject({ properties: { form: "acme/30min" }, context: { via: calendly, campaign: { source: "google", medium: "cpc" } } });

  // Cal.com says a booking by its old name and its new. The business's own address counts too.
  await vendor(page, "https://cal.shop.example/acme/intro/embed", { originator: "CAL", type: "bookingSuccessful", data: { booking: { uid: "u1" } } }, { originator: "CAL", type: "bookingSuccessfulV2", data: { uid: "u1", title: "Intro between Acme and Ann" } });
  embed("/cal", "https://cal.shop.example/acme/intro/embed");
  await page.goto(`${site.origin}/cal`);
  await send(page);
  await expect.poll(() => said("track", "Demo Booked").length, { timeout: 10_000 }).toBeGreaterThan(0);
  expect(said("track", "Demo Booked")[0].properties).toEqual({ form: "acme/intro" });

  // Only the form asked for.
  await vendor(page, "https://form.typeform.com/to/abc", { type: "form-submit", formId: "other", responseId: "r0" }, { type: "form-submit", formId: "abc", responseId: "r1" });
  embed("/typeform", "https://form.typeform.com/to/abc");
  await page.goto(`${site.origin}/typeform`);
  await send(page);
  await expect.poll(() => said("track", "Lead Created").filter((e) => e.properties.form === "Typeform").map((e) => e.properties.form_id), { timeout: 10_000 }).toEqual(["abc"]);

  const tally = JSON.stringify({ event: "Tally.FormSubmitted", payload: { id: "s1", formId: "t1", formName: "Ask for a quote", fields: [{ type: "INPUT_EMAIL", answer: { value: "ann@shop.example" } }, { type: "INPUT_TEXT", title: "Card", answer: { value: "4242 4242 4242 4242" } }] } });
  await vendor(page, "https://tally.so/embed/t1", tally);
  embed("/tally", "https://tally.so/embed/t1");
  await page.goto(`${site.origin}/tally`);
  await send(page);
  await expect.poll(() => said("track", "Lead Created").filter((e) => e.properties.form === "Ask for a quote").length, { timeout: 10_000 }).toBe(1);
  expect(said("identify")[0]).toMatchObject({ traits: { email: "ann@shop.example" } });
  expect(JSON.stringify([said("track"), said("identify")])).not.toContain("4242");

  // One of each was kept, and Calendly's is counted for it.
  const kept = (await site.rawLog()).filter((e) => e["type"] === "track");
  expect(kept.map((e) => `${e["event"]} ${(e["properties"] as { form: string }).form}`).sort()).toEqual(["Demo Booked acme/intro", "Lead Created Ask for a quote", "Lead Created Typeform", "Lead Created acme/30min"]);
  const [days] = await asSystem(site.t.db, (tx) => tx.select().from(sourceDays).where(sql`${sourceDays.sourceId} = ${calendly}`));
  expect(days).toMatchObject({ received: 1 });
});

test("B340 a HubSpot form old or new counts once, and says who sent it only when the visitor allows it", async ({ page, browser }) => {
  await connect("hubspot-forms");
  const old = { type: "hsFormCallback", eventName: "onFormSubmitted", id: "f-old", data: { submissionValues: { email: "ann@shop.example", firstname: "Ann", phone: "4242424242424242" } } };
  page_(
    "/contact",
    `<button id="old" onclick='postMessage(${JSON.stringify(old)}, "*")'>Old</button><button id="new">New</button><script>
    window.HubSpotFormsV4 = { getFormFromEvent: () => ({ getFormFieldValues: async () => [{ name: "0-1/email", value: "bo@shop.example" }] }) };
    document.getElementById("new").onclick = () => dispatchEvent(new CustomEvent("hs-form-event:on-submission:success", { detail: { formId: "f-new" } }));
    </script>`,
  );
  const said = sent(page);
  await publish(consent(["analytics"]));
  await page.goto(`${site.origin}/contact`);
  await page.locator("#old").click();
  await page.locator("#old").click();
  await page.locator("#new").click();
  await expect.poll(() => said("track").map((e) => e.properties.form_id), { timeout: 10_000 }).toEqual(["f-old", "f-new"]);
  // A card number in the phone field is never kept.
  await expect.poll(() => said("identify").map((e) => e.traits), { timeout: 10_000 }).toEqual([{ email: "ann@shop.example", firstName: "Ann" }, { email: "ann@shop.example", firstName: "Ann" }, { email: "bo@shop.example" }]);

  await publish(consent([]));
  const other = await (await browser.newContext()).newPage();
  const quiet = sent(other);
  await other.goto(`${site.origin}/contact`);
  await other.locator("#old").click();
  await expect.poll(() => quiet("track").length, { timeout: 10_000 }).toBe(1);
  expect(quiet("identify")).toEqual([]);
});

test("B340 a message from a page that isn't the vendor's counts nothing", async ({ page }) => {
  await publish(consent(["analytics"]));
  await connect("calendly");
  await vendor(page, "https://evil.example/", { event: "calendly.event_scheduled", payload: {} });
  page_("/", `<iframe src="https://evil.example/"></iframe>`);
  const said = sent(page);
  await page.goto(`${site.origin}/`);
  await send(page);
  await page.evaluate(() => (window as unknown as { olanva: { track(e: string): void } }).olanva.track("Marker"));
  await expect.poll(() => said("track").map((e) => e.event), { timeout: 10_000 }).toEqual(["Marker"]);
});

test("B346 a WhatsApp link opens with a short code in its message, counted once a page", async ({ page }) => {
  await publish(consent(["analytics"]));
  await connect("whatsapp", { hello: "Hello there" });
  page_(
    "/",
    `<a id="own" href="https://wa.me/60123456789?text=I%20like%20it">Chat</a><a id="bare" href="https://api.whatsapp.com/send?phone=60123456789"><b>Chat</b></a>
    <a id="friend" href="https://wa.me/?text=Look%20at%20this">Share</a><button onclick="window.open('https://wa.me/60123456789')">Bubble</button>
    <script>window.went = []; window.open = (u) => (went.push(u), null); addEventListener("click", (e) => { const a = e.target.closest("a"); if (a) { e.preventDefault(); went.push(a.href); } });</script>`,
  );
  const said = sent(page);
  await page.goto(`${site.origin}/`);
  await expect.poll(() => said("page").length, { timeout: 10_000 }).toBe(1);
  await page.locator("#friend").click();
  await page.locator("#own").click();
  await page.locator("#own").click();
  await page.locator("#bare b").click();
  await page.getByRole("button", { name: "Bubble" }).click();
  await expect.poll(() => said("track", "WhatsApp Opened").length, { timeout: 10_000 }).toBe(1);
  const { code } = said("track", "WhatsApp Opened")[0].properties;
  expect(code).toMatch(/^[2-9A-HJKMNP-Z]{5}$/);
  const went = (await page.evaluate(() => (window as unknown as { went: string[] }).went)).map((u) => [new URL(u).pathname, new URL(u).searchParams.get("text")]);
  expect(went).toEqual([["/", "Look at this"], ["/60123456789", `I like it (Ref ${code})`], ["/60123456789", `I like it (Ref ${code})`], ["/send", `Hello there (Ref ${code})`], ["/60123456789", `Hello there (Ref ${code})`]]);
  expect(await page.locator("#own").getAttribute("href")).toContain("I%20like%20it%20(Ref%20");
});

test("B347 a buyer is asked once how they heard, right after the order or on the thank you page", async ({ page, browser }) => {
  await publish(consent(["analytics"]));
  await connect("how-heard", { page: "/thank-you", answers: "A podcast\nA friend", other: "Autre", question: "How did you hear about us?", colour: "#ffd54a", corner: "Bottom left", look: "Dark" });
  // A site that allows no inline styles still shows it.
  site.files.set("/buy", { type: "text/html", headers: { "content-security-policy": "style-src 'self'" }, body: `<!doctype html><title>Shop</title><style>button { display: none !important }</style><a id="buy" href="#" onclick="olanva.track('Order Completed', { order_id: '1' }, { dedupKey: '1' })">Buy</a>${snippet(site.writeKey)}` });
  page_("/thank-you", "<h1>Thanks</h1>");
  const said = sent(page);
  await page.goto(`${site.origin}/buy`);
  const card = page.getByRole("dialog", { name: "How did you hear about us?" });
  await expect.poll(() => said("page").length, { timeout: 10_000 }).toBe(1);
  await expect(card).toHaveCount(0);
  await page.locator("#buy").click();
  await expect(card.getByRole("button")).toHaveCount(4);
  // As the business picked, with words that can be read on its colour.
  const box = (await card.boundingBox())!;
  expect(box.x).toBeLessThan(40);
  await expect(card).toHaveCSS("background-color", "rgb(36, 28, 31)");
  await card.getByRole("button", { name: "A friend" }).hover();
  await expect(card.getByRole("button", { name: "A friend" })).toHaveCSS("background-color", "rgb(255, 213, 74)");
  await expect(card.getByRole("button", { name: "A friend" })).toHaveCSS("color", "rgb(0, 0, 0)");
  await card.getByRole("button", { name: "A podcast" }).click();
  await expect(card.getByRole("status")).toHaveText("Thank you!");
  await expect.poll(() => said("track", "Heard About Us").length, { timeout: 10_000 }).toBe(1);
  const [order] = said("track", "Order Completed");
  expect(said("track", "Heard About Us")[0]).toMatchObject({ properties: { answer: "A podcast", of: order.messageId }, context: { quiet: true } });
  await page.goto(`${site.origin}/thank-you`);
  await expect.poll(() => said("page").length, { timeout: 10_000 }).toBe(2);
  await expect(card).toHaveCount(0);

  // A site that says thank you in a window of its own. The card is over it, and stays when it closes.
  page_("/popup", `<dialog id="d" style="width:300px">Thank you<button onclick="this.closest('dialog').close()">Done</button></dialog><button id="buy" onclick="d.showModal(); olanva.track('Order Completed')">Buy</button>`);
  const third = await (await browser.newContext()).newPage();
  const heard = sent(third);
  await third.goto(`${site.origin}/popup`);
  await third.locator("#buy").click();
  const over = third.getByRole("dialog", { name: "How did you hear about us?" });
  await over.getByRole("button", { name: "Autre" }).click();
  await third.getByRole("button", { name: "Done" }).click();
  await over.getByRole("button", { name: "A friend" }).click();
  await expect.poll(() => heard("track", "Heard About Us").map((e) => e.properties["answer"]), { timeout: 10_000 }).toEqual(["A friend"]);

  // The window opens after the card does, as a cart might.
  page_("/later", `<dialog id="d" style="width:300px">Cart</dialog><button id="add" onclick="olanva.track('Order Completed')">Add</button><button id="cart" onclick="d.showModal()">Cart</button>`);
  const fourth = await (await browser.newContext()).newPage();
  await fourth.goto(`${site.origin}/later`);
  await fourth.locator("#add").click();
  const under = fourth.getByRole("dialog", { name: "How did you hear about us?" });
  await expect(under).toBeVisible();
  await fourth.locator("#cart").click();
  await under.getByRole("button", { name: "Close" }).click();
  await expect(under).toHaveCount(0);

  // Someone else, with words of their own, by the page alone.
  const other = await (await browser.newContext()).newPage();
  const theirs = sent(other);
  await other.goto(`${site.origin}/thank-you`);
  const asked = other.getByRole("dialog", { name: "How did you hear about us?" });
  await asked.getByRole("button", { name: "Autre" }).click();
  await asked.getByRole("textbox", { name: "Autre" }).fill("My dentist");
  await asked.getByRole("button", { name: "Send" }).click();
  await expect.poll(() => theirs("track", "Heard About Us").map((e) => e.properties), { timeout: 10_000 }).toEqual([{ answer: "My dentist", own: true }]);
});
