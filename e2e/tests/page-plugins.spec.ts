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

const consent = (granted: string[]) => ({
  consent: { purposes: ["analytics", "marketing"], adapter: { adapter: "none", granted } },
});
const publish = (body: object) =>
  seedConfig(site.t.db, site.workspaceId, ++version, { v: 1, ...body }, new Date(Date.now() - 1000));
const page_ = (path: string, html: string) =>
  site.files.set(path, {
    type: "text/html",
    body: `<!doctype html><title>Shop</title>${html}${snippet(site.writeKey)}`,
  });
const connect = async (module: string, settings: Record<string, unknown> = {}) =>
  (
    await asSystem(site.t.db, (tx) =>
      tx
        .insert(sources)
        .values({
          workspaceId: site.workspaceId,
          name: module,
          type: "connector",
          writeKey: `wk_${module}`,
          origins: [],
          module,
          settings,
        })
        .returning({ id: sources.id }),
    )
  )[0]!.id;

// Stands in for a vendor's embedded page, which posts what it is told once its button is clicked.
async function vendor(page: Page, url: string, ...posts: unknown[]) {
  await page.route(url, (r) =>
    r.fulfill({
      contentType: "text/html",
      body: `<button onclick='for (const m of ${JSON.stringify(posts).replaceAll("'", "&#39;")}) parent.postMessage(m, "*")'>Send</button>`,
    }),
  );
}

function sent(page: Page) {
  // By id, as a page left early may send one again.
  const events = new Map<string, any>();
  page.on("request", (r) => {
    if (r.url().endsWith("/v1/batch"))
      for (const e of JSON.parse(r.postData() ?? "{}").batch ?? []) events.set(e.messageId, e);
  });
  return (type: string, event?: string) =>
    [...events.values()].filter((e) => e.type === type && (!event || e.event === event));
}
const send = (page: Page) => page.frameLocator("iframe").getByRole("button", { name: "Send" }).click();

test("B340 a booking or form from Calendly, Cal.com, Typeform or Tally counts once as the event picked for it, with the visit that brought it", async ({
  page,
}) => {
  await publish(consent(["analytics"]));
  const calendly = await connect("calendly");
  await connect("calcom", { event: "Demo Booked", address: "cal.shop.example" });
  await connect("typeform", { form: "abc" });
  await connect("tally");
  const said = sent(page);
  const embed = (path: string, src: string) => page_(path, `<iframe src="${src}"></iframe>`);

  const booked = {
    event: "calendly.event_scheduled",
    payload: { event: { uri: "https://api.calendly.com/e/1" }, invitee: { uri: "https://api.calendly.com/i/1" } },
  };
  await vendor(page, "https://calendly.com/acme/30min*", { event: "calendly.event_type_viewed" }, booked, booked);
  embed("/calendly", "https://calendly.com/acme/30min?embed_type=Inline");
  await page.goto(`${site.origin}/calendly?utm_source=google&utm_medium=cpc`);
  await send(page);
  await expect.poll(() => said("track", "Lead Created").length, { timeout: 10_000 }).toBeGreaterThan(0);
  expect(said("track", "Lead Created")[0]).toMatchObject({
    properties: { form: "acme/30min" },
    context: { via: calendly, campaign: { source: "google", medium: "cpc" } },
  });

  // Cal.com says a booking by its old name and its new. The business's own address counts too.
  await vendor(
    page,
    "https://cal.shop.example/acme/intro/embed",
    { originator: "CAL", type: "bookingSuccessful", data: { booking: { uid: "u1" } } },
    { originator: "CAL", type: "bookingSuccessfulV2", data: { uid: "u1", title: "Intro between Acme and Ann" } },
  );
  embed("/cal", "https://cal.shop.example/acme/intro/embed");
  await page.goto(`${site.origin}/cal`);
  await send(page);
  await expect.poll(() => said("track", "Demo Booked").length, { timeout: 10_000 }).toBeGreaterThan(0);
  expect(said("track", "Demo Booked")[0].properties).toEqual({ form: "acme/intro" });

  // Only the form asked for.
  await vendor(
    page,
    "https://form.typeform.com/to/abc",
    { type: "form-submit", formId: "other", responseId: "r0" },
    { type: "form-submit", formId: "abc", responseId: "r1" },
  );
  embed("/typeform", "https://form.typeform.com/to/abc");
  await page.goto(`${site.origin}/typeform`);
  await send(page);
  await expect
    .poll(
      () =>
        said("track", "Lead Created")
          .filter((e) => e.properties.form === "Typeform")
          .map((e) => e.properties.form_id),
      { timeout: 10_000 },
    )
    .toEqual(["abc"]);

  const tally = JSON.stringify({
    event: "Tally.FormSubmitted",
    payload: {
      id: "s1",
      formId: "t1",
      formName: "Ask for a quote",
      fields: [
        { type: "INPUT_EMAIL", answer: { value: "ann@shop.example" } },
        { type: "INPUT_TEXT", title: "Card", answer: { value: "4242 4242 4242 4242" } },
      ],
    },
  });
  await vendor(page, "https://tally.so/embed/t1", tally);
  embed("/tally", "https://tally.so/embed/t1");
  await page.goto(`${site.origin}/tally`);
  await send(page);
  await expect
    .poll(() => said("track", "Lead Created").filter((e) => e.properties.form === "Ask for a quote").length, {
      timeout: 10_000,
    })
    .toBe(1);
  expect(said("identify")[0]).toMatchObject({ traits: { email: "ann@shop.example" } });
  expect(JSON.stringify([said("track"), said("identify")])).not.toContain("4242 4242");

  // One of each was kept, and Calendly's is counted for it.
  // Asked until it is there, as a request seen leaving isn't yet one answered.
  const kept = async () =>
    (await site.rawLog())
      .filter((e) => e["type"] === "track")
      .map((e) => `${e["event"]} ${(e["properties"] as { form: string }).form}`)
      .sort();
  await expect
    .poll(kept, { timeout: 10_000 })
    .toEqual([
      "Demo Booked acme/intro",
      "Lead Created Ask for a quote",
      "Lead Created Typeform",
      "Lead Created acme/30min",
    ]);
  const [days] = await asSystem(site.t.db, (tx) =>
    tx
      .select()
      .from(sourceDays)
      .where(sql`${sourceDays.sourceId} = ${calendly}`),
  );
  expect(days).toMatchObject({ received: 1 });
});

test("B340 a HubSpot form old or new counts once, and says who sent it only when the visitor allows it", async ({
  page,
  browser,
}) => {
  await connect("hubspot-forms");
  const old = {
    type: "hsFormCallback",
    eventName: "onFormSubmitted",
    id: "f-old",
    data: { submissionValues: { email: "ann@shop.example", firstname: "Ann", phone: "4242424242424242" } },
  };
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
  await expect
    .poll(() => said("track").map((e) => e.properties.form_id), { timeout: 10_000 })
    .toEqual(["f-old", "f-new"]);
  // A card number in the phone field is never kept.
  await expect
    .poll(() => said("identify").map((e) => e.traits), { timeout: 10_000 })
    .toEqual([
      { email: "ann@shop.example", firstName: "Ann" },
      { email: "ann@shop.example", firstName: "Ann" },
      { email: "bo@shop.example" },
    ]);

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
  const went = (await page.evaluate(() => (window as unknown as { went: string[] }).went)).map((u) => [
    new URL(u).pathname,
    new URL(u).searchParams.get("text"),
  ]);
  expect(went).toEqual([
    ["/", "Look at this"],
    ["/60123456789", `I like it (Ref ${code})`],
    ["/60123456789", `I like it (Ref ${code})`],
    ["/send", `Hello there (Ref ${code})`],
    ["/60123456789", `Hello there (Ref ${code})`],
  ]);
  expect(await page.locator("#own").getAttribute("href")).toContain("I%20like%20it%20(Ref%20");
});

test("B347 a buyer is asked once how they heard, right after the order or on the thank you page", async ({
  page,
  browser,
}) => {
  await publish(consent(["analytics"]));
  await connect("how-heard", {
    page: "/thank-you",
    answers: "A podcast\nA friend",
    other: "Autre",
    question: "How did you hear about us?",
    colour: "#ffd54a",
    corner: "Bottom left",
    look: "Dark",
  });
  // A site that allows no inline styles still shows it.
  site.files.set("/buy", {
    type: "text/html",
    headers: { "content-security-policy": "style-src 'self'" },
    body: `<!doctype html><title>Shop</title><style>button { display: none !important }</style><a id="buy" href="#" onclick="olanva.track('Order Completed', { order_id: '1' }, { dedupKey: '1' })">Buy</a>${snippet(site.writeKey)}`,
  });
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
  expect(said("track", "Heard About Us")[0]).toMatchObject({
    properties: { answer: "A podcast", of: order.messageId },
    context: { quiet: true },
  });
  await page.goto(`${site.origin}/thank-you`);
  await expect.poll(() => said("page").length, { timeout: 10_000 }).toBe(2);
  await expect(card).toHaveCount(0);

  // A site that says thank you in a window of its own. The card is over it, and stays when it closes.
  page_(
    "/popup",
    `<dialog id="d" style="width:300px">Thank you<button onclick="this.closest('dialog').close()">Done</button></dialog><button id="buy" onclick="d.showModal(); olanva.track('Order Completed')">Buy</button>`,
  );
  const third = await (await browser.newContext()).newPage();
  const heard = sent(third);
  await third.goto(`${site.origin}/popup`);
  await third.locator("#buy").click();
  const over = third.getByRole("dialog", { name: "How did you hear about us?" });
  await over.getByRole("button", { name: "Autre" }).click();
  await third.getByRole("button", { name: "Done" }).click();
  await over.getByRole("button", { name: "A friend" }).click();
  await expect
    .poll(() => heard("track", "Heard About Us").map((e) => e.properties["answer"]), { timeout: 10_000 })
    .toEqual(["A friend"]);

  // The window opens after the card does, as a cart might.
  page_(
    "/later",
    `<dialog id="d" style="width:300px">Cart</dialog><button id="add" onclick="olanva.track('Order Completed')">Add</button><button id="cart" onclick="d.showModal()">Cart</button>`,
  );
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
  await expect
    .poll(() => theirs("track", "Heard About Us").map((e) => e.properties), { timeout: 10_000 })
    .toEqual([{ answer: "My dentist", own: true }]);
});

test("B356 a site asks how they heard in its own design, before or after the script is there, and our card stays away", async ({
  page,
  browser,
}) => {
  await publish(consent(["analytics"]));
  await connect("how-heard", { answers: "A podcast\nA friend", question: "Where from?" });
  // The tag's own calls wait for the script, and so does this.
  const own = `<div id="own" hidden><b></b><button>A friend</button></div><script>
    window.asked = 0;
    window.use = () => olanva.plugin("how-heard", (heard) => {
      window.heard = heard;
      heard.onAsk(() => {
        window.asked++;
        own.hidden = false;
        own.querySelector("b").textContent = heard.question + " " + [...heard.answers].sort().join(", ");
        own.querySelector("button").onclick = () => { heard.answer("A friend"); heard.answer("A podcast"); };
      });
    });
    const buy = () => olanva.track("Order Completed", { order_id: "1" });
  </script><button id="buy" onclick="buy()">Buy</button>`;
  site.files.set("/early", {
    type: "text/html",
    body: `<!doctype html><title>Shop</title>${snippet(site.writeKey)}${own}<script>window.use(); olanva.plugin("nothing", () => { throw new Error("not connected") });</script>`,
  });
  site.files.set("/late", {
    type: "text/html",
    body: `<!doctype html><title>Shop</title>${snippet(site.writeKey)}${own}`,
  });
  const said = sent(page);
  await page.goto(`${site.origin}/early`);
  await expect.poll(() => said("page").length, { timeout: 10_000 }).toBe(1);
  await page.locator("#buy").click();
  await expect(page.locator("#own b")).toHaveText("Where from? A friend, A podcast");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.locator("#own button").click();
  await expect.poll(() => said("track", "Heard About Us").length, { timeout: 10_000 }).toBe(1);
  expect(said("track", "Heard About Us")[0].properties).toMatchObject({
    answer: "A friend",
    of: said("track", "Order Completed")[0].messageId,
  });
  // Not asked again, on any page.
  await page.goto(`${site.origin}/early`);
  await expect.poll(() => said("page").length, { timeout: 10_000 }).toBe(2);
  await page.locator("#buy").click();
  await expect.poll(() => said("track", "Order Completed").length, { timeout: 10_000 }).toBe(2);
  expect(await page.evaluate(() => [(window as any).asked, (window as any).heard.done])).toEqual([0, true]);

  // Set to the site's own design, nothing of ours shows, and code that comes late is told at once.
  await asSystem(site.t.db, (tx) =>
    tx
      .update(sources)
      .set({ settings: { answers: "A podcast\nA friend", question: "Where from?", show: "My site's own design" } })
      .where(sql`${sources.module} = 'how-heard'`),
  );
  const other = await (await browser.newContext()).newPage();
  await other.goto(`${site.origin}/late`);
  await other.waitForFunction(() => !Array.isArray((window as any).olanva));
  await other.locator("#buy").click();
  await other.waitForTimeout(300);
  await expect(other.getByRole("dialog")).toHaveCount(0);
  await other.evaluate(() => (window as any).use());
  await expect(other.locator("#own b")).toHaveText("Where from? A friend, A podcast");
});

test("B356 a site gets the WhatsApp code for a QR code or a button of its own", async ({ page }) => {
  await publish(consent(["analytics"]));
  await connect("whatsapp");
  page_("/", "");
  const said = sent(page);
  await page.goto(`${site.origin}/`);
  await page.waitForFunction(() => !Array.isArray((window as any).olanva));
  const [code, link] = await page.evaluate(
    () =>
      new Promise<string[]>((done) =>
        (window as any).olanva.plugin(
          "whatsapp",
          (c: any) => (c.opened(), done([c.code, c.link("https://wa.me/60123456789")])),
        ),
      ),
  );
  expect(new URL(link!).searchParams.get("text")).toBe(`Hi! I have a question. (Ref ${code})`);
  await expect
    .poll(() => said("track", "WhatsApp Opened").map((e) => e.properties.code), { timeout: 10_000 })
    .toEqual([code]);
});

const asks = (purposes = ["analytics", "marketing"]) => ({ consent: { purposes, adapter: { adapter: "api" } } });

test("B360 Olanva's consent banner holds everything back until a visitor answers, keeps the answer, and lets them change it", async ({
  page,
}) => {
  await publish(asks());
  await connect("consent-banner", { policy: "/privacy", names: "marketing: Ads, so what you see fits you" });
  const said = sent(page);
  page_("/", '<h1>Shop</h1><p>Hello</p><a href="#cookie-choices">Cookies</a>');
  await page.goto(`${site.origin}/`);
  const banner = page.getByRole("dialog", { name: "Your choice on cookies" });
  await expect(banner.getByRole("link", { name: "Privacy policy" })).toHaveAttribute("href", "/privacy");
  await page.evaluate(() => (window as any).olanva.track("Before"));
  await page.waitForTimeout(500);
  expect(said("track")).toEqual([]);
  // Yes and no are alike.
  const look = (name: string) =>
    banner.getByRole("button", { name }).evaluate((b) => {
      const c = getComputedStyle(b);
      return [c.backgroundColor, c.color, c.fontSize, c.fontWeight, Math.round(b.getBoundingClientRect().height)];
    });
  expect(await look("Refuse all")).toEqual(await look("Allow all"));

  await banner.getByRole("button", { name: "Choose" }).click();
  await expect(banner.getByRole("checkbox", { name: /^Necessary/ })).toBeDisabled();
  await expect(banner.getByRole("checkbox", { name: "Ads So what you see fits you" })).not.toBeChecked();
  await banner.getByRole("checkbox", { name: /^Analytics/ }).check();
  await banner.getByRole("button", { name: "Keep my choice" }).click();
  await expect(banner).toHaveCount(0);
  await expect.poll(() => said("track", "Before").length, { timeout: 10_000 }).toBe(1);
  expect(said("track", "Before")[0].context.consent).toMatchObject({
    purposes: ["necessary", "analytics"],
    signals: { cmp: "olanva", answered: true },
  });

  // Not asked on the next page, which counts under the same answer.
  await page.reload();
  const again = page.getByRole("button", { name: "Your choice on cookies" });
  await expect(again).toBeVisible();
  await expect(banner).toHaveCount(0);
  await page.evaluate(() => (window as any).olanva.track("Later"));
  await expect
    .poll(() => said("track", "Later")[0]?.context.consent.purposes, { timeout: 10_000 })
    .toEqual(["necessary", "analytics"]);

  // Changed from the corner, and by a link of the site's.
  await again.click();
  await expect(banner.getByRole("checkbox", { name: /^Analytics/ })).toBeChecked();
  await banner.getByRole("button", { name: "Keep my choice" }).click();
  await page.getByRole("link", { name: "Cookies" }).click();
  await banner.getByRole("button", { name: "Refuse all" }).click();
  await page.evaluate(() => (window as any).olanva.track("After"));
  await expect
    .poll(() => said("track", "After")[0]?.context.consent.purposes, { timeout: 10_000 })
    .toEqual(["necessary"]);

  // A choice added since is asked about, and so is everything after the months chosen.
  await page.evaluate(() => {
    const k = JSON.parse(localStorage.getItem("ol_choice")!);
    localStorage.setItem("ol_choice", JSON.stringify({ ...k, asked: ["analytics"] }));
  });
  await page.reload();
  await banner.getByRole("button", { name: "Refuse all" }).click();
  await page.evaluate(() => {
    const k = JSON.parse(localStorage.getItem("ol_choice")!);
    localStorage.setItem("ol_choice", JSON.stringify({ ...k, at: Date.now() - 200 * 24 * 60 * 60 * 1000 }));
  });
  await page.reload();
  await expect(banner).toBeVisible();
});

test("B360 a choice the browser refuses by itself stays off, even when all are allowed", async ({ page }) => {
  await publish(asks());
  await connect("consent-banner");
  const said = sent(page);
  await page.addInitScript(() => Object.defineProperty(navigator, "globalPrivacyControl", { value: true }));
  page_("/", "<h1>Shop</h1>");
  await page.goto(`${site.origin}/`);
  const banner = page.getByRole("dialog", { name: "Your choice on cookies" });
  await banner.getByRole("button", { name: "Choose" }).click();
  await expect(banner.getByRole("checkbox", { name: /^Marketing/ })).toBeDisabled();
  await banner.getByRole("button", { name: "Allow all" }).click();
  await page.evaluate(() => (window as any).olanva.track("Done"));
  await expect
    .poll(() => said("track", "Done")[0]?.context.consent.purposes, { timeout: 10_000 })
    .toEqual(["necessary", "analytics"]);
});

test("B361 a script marked with what it needs runs once that is allowed, in its place, and is gone when it is taken back", async ({
  page,
}) => {
  await publish(asks());
  await connect("consent-banner");
  const marked = (needs: string, does: string) =>
    `<script type="text/plain" data-olanva-needs="${needs}">${does}</script>`;
  page_(
    "/",
    `<h1>Shop</h1><script>window.ran = [];</script>${marked("marketing", 'ran.push("ads")')}${marked("analytics", 'ran.push("counts")')}${marked("analytics marketing", 'ran.push("both")')}`,
  );
  await page.goto(`${site.origin}/`);
  const ran = () => page.evaluate(() => (window as any).ran);
  const banner = page.getByRole("dialog", { name: "Your choice on cookies" });
  await banner.getByRole("button", { name: "Choose" }).click();
  expect(await ran()).toEqual([]);
  await banner.getByRole("checkbox", { name: /^Analytics/ }).check();
  await banner.getByRole("button", { name: "Keep my choice" }).click();
  expect(await ran()).toEqual(["counts"]);
  const button = page.getByRole("button", { name: "Your choice on cookies" });
  await button.click();
  await banner.getByRole("button", { name: "Allow all" }).click();
  expect(await ran()).toEqual(["counts", "ads", "both"]);
  await page.reload();
  await expect.poll(ran).toEqual(["ads", "counts", "both"]);
  await button.click();
  await Promise.all([page.waitForEvent("load"), banner.getByRole("button", { name: "Refuse all" }).click()]);
  await expect(button).toBeVisible();
  expect(await ran()).toEqual([]);
});

test("B362 the banner stays away while Consent listens to another", async ({ page }) => {
  await publish(consent(["analytics"]));
  await connect("consent-banner");
  const said = sent(page);
  page_("/", "<h1>Shop</h1>");
  await page.goto(`${site.origin}/`);
  await page.evaluate(() => (window as any).olanva.track("Open"));
  await expect.poll(() => said("track", "Open").length, { timeout: 10_000 }).toBe(1);
  await expect(page.getByRole("dialog", { name: "Your choice on cookies" })).toHaveCount(0);
});

test("B362 a site can ask what visitors allow in its own design", async ({ page }) => {
  await publish(asks());
  await connect("consent-banner");
  const said = sent(page);
  page_("/", `<h1>Shop</h1><div id="own" hidden></div>`);
  site.files.get("/")!.body += `<script>
    olanva.plugin("consent-banner", (c) => c.onAsk(() => {
      const own = document.getElementById("own");
      own.hidden = false;
      own.replaceChildren(...c.choices.map((x) => { const b = document.createElement("button"); b.textContent = "Only " + x.name; b.onclick = () => (c.choose([x.id]), own.hidden = true); return b; }));
    }));
  </script>`;
  await page.goto(`${site.origin}/`);
  await page.getByRole("button", { name: "Only Analytics" }).click();
  await expect(page.getByRole("dialog", { name: "Your choice on cookies" })).toHaveCount(0);
  await page.evaluate(() => (window as any).olanva.track("Own"));
  await expect
    .poll(() => said("track", "Own")[0]?.context.consent.purposes, { timeout: 10_000 })
    .toEqual(["necessary", "analytics"]);
  // Asked once, as with ours.
  await page.reload();
  await expect.poll(() => page.evaluate(() => !Array.isArray((window as any).olanva))).toBe(true);
  await expect(page.locator("#own")).toBeHidden();
});

test("B373 the visitor's id goes along on a Shopify cart and a Stripe payment link, once they allow one, and comes off the cart when they don't", async ({
  page,
}) => {
  await publish(asks());
  await connect("shopify", {});
  await connect("stripe", {});
  const carts: any[] = [];
  await page.route("**/cart/update.js", (r) => (carts.push(r.request().postDataJSON()), r.fulfill({ json: {} })));
  await page.route("https://buy.stripe.com/**", (r) => r.fulfill({ contentType: "text/html", body: "<h1>Pay</h1>" }));
  page_(
    "/",
    '<script>window.Shopify = { routes: { root: "/en/" } };</script><a id="pay" href="https://buy.stripe.com/abc?prefilled_email=a">Pay</a><a id="own" href="https://buy.stripe.com/abc?client_reference_id=mine" target="_blank">Own</a>',
  );
  await page.goto(`${site.origin}/`);
  const id = () => page.evaluate(() => (window as any).olanva.visitorId());
  await expect.poll(() => page.evaluate(() => !Array.isArray((window as any).olanva))).toBe(true);
  expect(await id()).toBeUndefined();
  await page.evaluate(() => (window as any).olanva.consent(["analytics"]));
  const visitor = await id();
  expect(visitor).toMatch(/^[0-9a-f-]{36}$/);
  await expect.poll(() => carts).toEqual([{ attributes: { __olanva: visitor } }]);
  await page.evaluate(() => (window as any).olanva.consent([]));
  await expect.poll(() => carts.at(-1)).toEqual({ attributes: { __olanva: "" } });
  await page.evaluate(() => (window as any).olanva.consent(["analytics"]));
  const again = await id();
  await page.locator("#pay").click();
  await expect(page).toHaveURL(`https://buy.stripe.com/abc?prefilled_email=a&client_reference_id=${again}`);
});

test("B377 a WordPress form counts once the site says it was sent, with who sent it, and not one that failed", async ({
  page,
}) => {
  await publish(consent(["analytics"]));
  await connect("wordpress-forms");
  const said = sent(page);
  // A stand-in for jQuery's own events, which no browser event tells of.
  page_(
    "/",
    `<script>
    const heard = {};
    window.jQuery = (at) => ({ on: (n, f) => (heard[n] ??= []).push(f) });
    window.trigger = (n, target, ...rest) => (heard[n] ?? []).forEach((f) => f({ target }, ...rest));
  </script>
  <div class="wpcf7"><form id="cf"><input type="email" name="your-email"><button>Send CF7</button></form></div>
  <form id="gform_4"><input type="email" name="input_1"><input type="tel" name="input_2"><button>Send GF</button></form>
  <form class="elementor-form" name="Quote"><input name="form_fields[email]"><button>Send Elementor</button></form>
  <script>for (const f of document.forms) f.addEventListener("submit", (e) => { e.preventDefault(); });</script>`,
  );
  await page.goto(`${site.origin}/`);
  await page.waitForLoadState("load");
  await page.locator("#cf input").fill("ann@shop.example");
  await page.getByRole("button", { name: "Send CF7" }).click();
  await page.waitForTimeout(300);
  expect(said("track")).toEqual([]);
  await page.evaluate(() =>
    document
      .querySelector(".wpcf7")!
      .dispatchEvent(new CustomEvent("wpcf7mailsent", { bubbles: true, detail: { contactFormId: 12 } })),
  );
  await page.locator("#gform_4 input[type=email]").fill("bo@shop.example");
  await page.getByRole("button", { name: "Send GF" }).click();
  await page.evaluate(
    () => (
      document.querySelector("#gform_4")!.remove(),
      (window as any).trigger("gform_confirmation_loaded", document, 4)
    ),
  );
  await page.getByRole("button", { name: "Send Elementor" }).click();
  await page.evaluate(() => (window as any).trigger("submit_success", document.querySelector(".elementor-form")));
  await expect
    .poll(() => said("track", "Lead Created").map((e) => e.properties), { timeout: 10_000 })
    .toEqual([{ form: "Contact Form 7", form_id: "12" }, { form: "Gravity Forms", form_id: "4" }, { form: "Quote" }]);
  expect(said("identify").map((e) => e.traits.email)).toEqual(["ann@shop.example", "bo@shop.example"]);
});
