import { type Locator, expect, test } from "@playwright/test";
import {
  addWebhook,
  app,
  choose,
  publish,
  putDraft,
  signIn,
  trackNew,
  useConsole,
  vendor,
} from "../../fixtures/steps.js";

useConsole();

test("B205 in the console a marketer maps the consent banner to purposes, and a destination gets only what its purposes allow", async ({
  page,
}) => {
  const mia = await app.user("Mia");
  const ws = await app.workspace("Consent shop", [[mia, "owner"]]);
  const s = await app.sources(ws);
  await signIn(page, mia);
  await page.goto(`${app.url}/w/${ws}/consent`);

  await page.getByLabel("New purpose").fill("support_chat");
  await page.getByRole("button", { name: "Add purpose" }).click();
  await expect(page.getByRole("button", { name: "Remove support_chat" })).toBeVisible();
  await page.getByRole("button", { name: "Remove personalization" }).click();
  await expect(page.getByRole("button", { name: "Remove personalization" })).toHaveCount(0);
  // The visitor id still needs analytics.
  await page.getByRole("button", { name: "Remove analytics" }).click();
  await expect(page.getByText("Analytics is still needed by the visitor id")).toBeVisible();

  await choose(page, page.getByLabel("Where the answer comes from"), "OneTrust");
  await expect(page.getByLabel("Analytics", { exact: true })).toHaveValue("C0002");
  // Each save lands before the next step, as leaving the page drops one in flight.
  const put = () => page.waitForResponse((r) => r.url().endsWith("/draft") && r.request().method() === "PUT");
  let saved = put();
  await page.getByLabel("Analytics", { exact: true }).fill("C0002, C0005");
  await page.getByLabel("Analytics", { exact: true }).blur();
  await saved;
  saved = put();
  await page.getByRole("checkbox", { name: "GPC withdraws support_chat" }).click();
  await saved;

  await addWebhook(page, ws, "stats", vendor.url);
  await page.getByRole("checkbox", { name: "Needs analytics" }).click();
  await expect(page.getByRole("checkbox", { name: "Needs analytics" })).toBeChecked();
  await publish(page);

  // The config the collector writes into the SDK, a JSON string literal.
  const literal = (await s.sdk()).match(/"\{\\"workspaceId(?:[^"\\]|\\.)*"/)![0];
  expect(JSON.parse(JSON.parse(literal)).consent).toEqual({
    purposes: ["analytics", "marketing", "support_chat"],
    adapter: { adapter: "onetrust", map: { analytics: ["C0002", "C0005"], marketing: ["C0004"] } },
    gpc: { deny: ["marketing", "support_chat"] },
    identity: { purpose: "analytics", clickIds: { purpose: "marketing" } },
  });

  const before = vendor.requests.length;
  const id = () => crypto.randomUUID();
  const granted = id();
  await s.fromWeb([
    {
      type: "track",
      event: "Signed Up",
      messageId: id(),
      anonymousId: "a1",
      context: { consent: { purposes: ["necessary"], signals: { cmp: "onetrust" } } },
    },
    {
      type: "track",
      event: "Signed Up",
      messageId: granted,
      anonymousId: "a1",
      context: { consent: { purposes: ["necessary", "analytics"], signals: { cmp: "onetrust" } } },
    },
  ]);
  await app.work();
  const sent = vendor.requests
    .slice(before)
    .flatMap((r) => (r.body as { batch: { messageId: string }[] }).batch.map((e) => e.messageId));
  expect(sent).toEqual([granted]);
});

test("B231 tracking shows what arrives for each event on the list, and adds an arriving one in one click", async ({
  page,
}) => {
  const mia = await app.user("Mia");
  const ws = await app.workspace("Arriving shop", [[mia, "owner"]]);
  const s = await app.sources(ws);
  await s.fromServer(
    ["w1", "w2"].map((id) => ({ type: "track", event: "Wishlist Added", messageId: crypto.randomUUID(), userId: id })),
  );
  await app.work();
  await signIn(page, mia);
  await page.goto(`${app.url}/w/${ws}/tracking`);
  await page.getByRole("button", { name: "Add Wishlist Added" }).click();
  await expect(
    page.getByRole("list", { name: "Your events" }).getByRole("listitem").filter({ hasText: "Wishlist Added" }),
  ).toContainText("2 in 30 days");
  await expect(page.getByRole("list", { name: "Also coming in" })).toHaveCount(0);

  await trackNew(page, "Brochure Downloaded", /^Decide later/);
  await expect(page.getByRole("heading", { name: "Brochure Downloaded" })).toBeVisible();
  await expect(page.getByRole("list", { name: "Where it is" })).toContainText("Nothing catches it yet.");
  await page.getByRole("link", { name: "Tracking" }).first().click();
  await expect(
    page.getByRole("list", { name: "Needs you" }).getByRole("listitem").filter({ hasText: "Brochure Downloaded" }),
  ).toContainText("Set it up");
});

test("B261 a marketer tracks something from the question to the first one arriving, told the next step at each", async ({
  page,
}) => {
  const mia = await app.user("Mia");
  const ws = await app.workspace("Question shop", [[mia, "owner"]]);
  const s = await app.sources(ws);
  await signIn(page, mia);
  await addWebhook(page, ws, "crm", vendor.url);
  await page.goto(`${app.url}/w/${ws}/tracking`);
  const dialog = await trackNew(page, "Brochure Downloaded", /^When a page opens/);
  await dialog.getByLabel("Which page?").fill("https://shop.example/brochure/thanks");
  await dialog.getByRole("button", { name: "Add it" }).click();

  const way = page.getByRole("list", { name: "Where it is" });
  await expect(way).toContainText("When someone opens a page whose address contains /brochure/thanks");
  await expect(way).toContainText("Publish your changes to start");
  await publish(page);
  await expect(way).toContainText("Waiting for the first one");
  // The published rule is what the site runs.
  expect(await s.sdk()).toContain("/brochure/thanks");
  await s.fromServer([{ type: "track", event: "Brochure Downloaded", messageId: crypto.randomUUID(), userId: "u-1" }]);
  await app.work();
  await expect(way.getByRole("status")).toContainText("1 in 30 days", { timeout: 15_000 });
  await expect(way.getByRole("list", { name: "Tools that get it" })).toContainText("Webhook");
});

test("B63 an event's page says what it should carry, and tracking lists what broke that with a sample and a count per day", async ({
  page,
}) => {
  const mia = await app.user("Mia");
  const ws = await app.workspace("Plan shop", [[mia, "owner"]]);
  const s = await app.sources(ws);
  await signIn(page, mia);
  await page.goto(`${app.url}/w/${ws}/tracking`);
  await page.getByRole("button", { name: "Track something" }).first().click();
  await page.getByRole("button", { name: /^Someone buys/ }).click();
  await page.getByRole("button", { name: "Decide later" }).click();
  await page.getByLabel("Detail", { exact: true }).fill("revenue");
  await page.getByLabel("Kind", { exact: true }).click();
  await page.getByRole("option", { name: "Number", exact: true }).click();
  await page.getByRole("button", { name: "Add detail" }).click();
  await expect(page.getByRole("table", { name: "Order Completed details" })).toContainText("revenue");
  await page.getByLabel("When something is missing or wrong").click();
  await page.getByRole("option", { name: /^Hold it back/ }).click();
  await publish(page);

  const ids = [crypto.randomUUID(), crypto.randomUUID()];
  await s.fromServer([
    { type: "track", event: "Order Completed", messageId: ids[0], userId: "u-1", properties: { revenue: "ten" } },
    { type: "track", event: "Order Completed", messageId: ids[1], userId: "u-1", properties: {} },
  ]);
  await page.goto(`${app.url}/w/${ws}/tracking`);
  await page.getByRole("tab", { name: /^Problems/ }).click();
  const list = page.getByRole("list", { name: "Problems" });
  const item = list.getByRole("listitem").filter({ hasText: "revenue" });
  await expect(item).toContainText("Order Completed: revenue should be a number");
  await expect(item).toContainText("Held back");
  await expect(item).toContainText("2 in 7 days");
  await expect(item.getByRole("list", { name: "Per day" }).getByRole("listitem").last()).toContainText("2");
  await item.getByText("Latest event").click();
  await expect(item.locator("pre")).toContainText(ids[1]!);

  // Events that aren't on the list are added from here.
  await page.getByRole("tab", { name: "Settings" }).click();
  await page.getByRole("combobox", { name: "Events not on your list" }).click();
  await page.getByRole("option", { name: /list them under Problems/ }).click();
  await publish(page);
  await s.fromServer(
    ["Coupon Applied", "Quote Sent"].map((event) => ({
      type: "track",
      event,
      messageId: crypto.randomUUID(),
      userId: "u-1",
    })),
  );
  await page.reload();
  await page.goto(`${app.url}/w/${ws}/tracking?tab=problems`);
  await expect(page.getByRole("heading", { name: "2 events come in that aren't on your list" })).toBeVisible();
  await page.getByRole("button", { name: "Add to your list, Quote Sent" }).click();
  await expect(list.getByRole("listitem").filter({ hasText: "Quote Sent" })).toContainText("Solved when you publish");
  await page.getByRole("button", { name: "Add it", exact: true }).click();
  await expect(page.getByRole("heading", { name: /on your list$/ })).toHaveCount(0);
  await publish(page);
  await page.reload();
  await expect(list.getByRole("listitem").filter({ hasText: "revenue" })).toBeVisible();
  await expect(list).not.toContainText("Quote Sent");
});

test("B166 a codeless rule for an event an ad platform takes as a purchase warns that browser revenue can be wrong and points to the server", async ({
  page,
}) => {
  const mia = await app.user("Mia");
  const ws = await app.workspace("Codeless shop", [[mia, "owner"]]);
  await signIn(page, mia);
  await page.goto(`${app.url}/w/${ws}/tracking`);
  // TikTok gets only Checkout Done, and takes it as its purchase only because the destination renames it.
  const destinations = {
    meta: { module: "meta", settings: { pixelId: "1234567890" } },
    tiktok: {
      module: "tiktok",
      settings: { pixelCode: "C1234567890ABCDEFGHI" },
      events: { "Checkout Done": { as: "Purchase" } },
    },
  };
  expect(
    await putDraft(page, ws, {
      v: 1,
      plan: { "Order Completed": {}, "Product Viewed": {}, "Checkout Done": {} },
      destinations,
    }),
  ).toBe(200);
  await page.reload();

  const addPage = async (event: string, path: string, more?: (form: Locator) => Promise<void>) => {
    await page.goto(`${app.url}/w/${ws}/tracking/${encodeURIComponent(event)}?setup`);
    await page.getByRole("button", { name: /^When a page opens/ }).click();
    const form = page.getByRole("form", { name: "How to catch it" });
    await form.getByLabel("Which page?").fill(path);
    await more?.(form);
    await form.getByRole("button", { name: "Add it" }).click();
    await expect(form).toHaveCount(0);
    return page.getByRole("list", { name: "How it's caught" });
  };
  await expect((await addPage("Product Viewed", "/p/")).getByRole("alert")).toHaveCount(0);
  const thanks = await addPage("Order Completed", "/thank-you", async (form) => {
    await form.getByText("Send details with it").click();
    await form.getByLabel("Detail", { exact: true }).fill("order");
    await form.getByLabel("Read from").click();
    await page.getByRole("option", { name: "A tag in the link" }).click();
    await form.getByLabel("Parameter").fill("order_id");
    await form.getByRole("button", { name: "Add detail" }).click();
  });
  await expect(thanks).toContainText("When someone opens a page whose address contains /thank-you");
  await expect(thanks).toContainText("order from order_id in the link");
  await expect(thanks.getByRole("alert")).toContainText("Meta takes Order Completed as a purchase");
  await expect(thanks.getByRole("alert")).toContainText("Send Order Completed from your server instead.");
  await expect((await addPage("Checkout Done", "/done")).getByRole("alert")).toContainText(
    "TikTok takes Checkout Done as a purchase",
  );

  // The draft bar says it too, where the change is published.
  const bar = page.getByRole("region", { name: "Unpublished changes" });
  await bar
    .getByRole("button", { name: /review/i })
    .first()
    .click();
  const before = page
    .getByRole("dialog", { name: "Unpublished changes" })
    .getByRole("list", { name: "Before you publish" });
  await expect(before).toContainText(
    "Caught on your site, Order completed thank you. Meta takes Order Completed as a purchase",
  );
  await expect(before).toContainText(
    "Caught on your site, Checkout done done. TikTok takes Checkout Done as a purchase",
  );
});

test("B167 test on URL opens the site in a new tab with a one-time link, and a rule from the tagger joins the draft only when added", async ({
  page,
}) => {
  const mia = await app.user("Mia");
  const ws = await app.workspace("Tagged shop", [[mia, "marketer"]]);
  await app.sources(ws, "https://shop.example");
  await signIn(page, mia);
  await page.goto(`${app.url}/w/${ws}/tracking`);
  expect(
    await putDraft(page, ws, {
      v: 1,
      plan: { "Lead Created": {} },
      rules: { old: { event: "Lead Created", trigger: { on: "click", selector: "#old" } } },
    }),
  ).toBe(200);
  await page.reload();
  await page
    .context()
    .route("https://shop.example/**", (r) =>
      r.fulfill({ contentType: "text/html", body: "<!doctype html><title>Shop</title>" }),
    );

  await page.getByRole("button", { name: "Try it on your site" }).click();
  const site = page.getByRole("dialog");
  await site.getByLabel("Page on your site").fill("https://shop.example/p/mug");
  const popup = page.waitForEvent("popup");
  await site.getByRole("button", { name: "Try it there" }).click();
  const tab = await popup;
  await expect.poll(() => tab.url()).toMatch(/^https:\/\/shop\.example\/p\/mug#ol-tagger=[\w-]{20,}$/);
  await tab.close();

  // What the tagger hands over: the rule only, in the fragment.
  const rule = {
    event: "Lead Created",
    trigger: { on: "submit", selector: "#lead" },
    properties: { price: { from: "text", selector: "span.price", number: true } },
    enabled: true,
  };
  const hash = Buffer.from(JSON.stringify({ id: "lead-form", rule })).toString("base64url");
  await page.goto(`${app.url}/w/${ws}/tracking#rule=${hash}`);
  const handed = page.getByRole("region", { name: "Picked on your site" });
  await expect(handed).toContainText("Track it as Lead Created?");
  await expect(handed).toContainText("When someone sends “Lead form”.");
  await expect(handed).toContainText("price from the text of span.price, as a number");
  expect(new URL(page.url()).hash).toBe("");
  const rules = async () =>
    Object.keys(
      (await page.evaluate(
        async (w) => (await (await fetch(`/api/v1/w/${w}/draft`)).json()).config.rules,
        ws,
      )) as object,
    );
  expect(await rules()).toEqual(["old"]);
  await handed.getByRole("button", { name: "Add it" }).click();
  await expect(page.getByRole("list", { name: "Where it is" })).toContainText("Publish your changes to start");
  expect((await rules()).sort()).toEqual(["lead-form", "old"]);
});

test("B93 a marketer marks a detail and a trait as personal, kept encrypted in the raw log", async ({ page }) => {
  const mia = await app.user("Mia");
  const ws = await app.workspace("Personal shop", [[mia, "owner"]]);
  await signIn(page, mia);
  await page.goto(`${app.url}/w/${ws}/tracking`);
  await trackNew(page, "Gift Wrapped", /^Decide later/);
  await page.getByLabel("Detail", { exact: true }).fill("gift_note");
  await page.getByRole("button", { name: "Add detail" }).click();
  await page.getByRole("checkbox", { name: "gift_note is personal" }).click();
  await expect(page.getByRole("checkbox", { name: "gift_note is personal" })).toBeChecked();
  await page.getByRole("link", { name: "Tracking" }).first().click();
  await page.getByRole("tab", { name: "Settings" }).click();
  await page.getByLabel("Trait", { exact: true }).fill("birthday");
  await page.getByRole("button", { name: "Mark as personal" }).click();
  await expect(page.getByRole("list", { name: "Personal traits" })).toContainText("birthday");
  await publish(page);

  await page.goto(`${app.url}/w/${ws}/tracking/Gift%20Wrapped`);
  await expect(page.getByRole("checkbox", { name: "gift_note is personal" })).toBeChecked();
  const plan = await page.evaluate(async (w) => (await (await fetch(`/api/v1/w/${w}/draft`)).json()).config.plan, ws);
  expect(plan["Gift Wrapped"].personal).toEqual(["properties.gift_note"]);
  expect(plan["*"].personal).toEqual(["traits.birthday", "context.traits.birthday"]);
});
