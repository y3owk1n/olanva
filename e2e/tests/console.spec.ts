import { readFile } from "node:fs/promises";
import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { and, eq, sql } from "drizzle-orm";
import { adCosts, asSystem, events, fxRates, pageTests, shortLinks, sources, workspaces } from "@olanva/db";
import { fakeVendor, freshWarehouseDatabase, via, type FakeVendor } from "@olanva/testkit";
import { startConsole, type ConsoleApp } from "../fixtures/console.js";

let app: ConsoleApp;
let vendor: FakeVendor;
test.beforeAll(async () => {
  vendor = await fakeVendor();
  app = await startConsole(via(vendor));
});
test.afterAll(async () => {
  await vendor.close();
  await app.close();
});

async function signIn(page: Page, u: { email: string; password: string }) {
  await page.goto(`${app.url}/sign-in`);
  await page.getByLabel("Email").fill(u.email);
  await page.getByLabel("Password").fill(u.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((url) => url.pathname !== "/sign-in");
}

async function addWebhook(
  page: Page,
  ws: string,
  name: string,
  url: string,
  secrets: { signing?: string; authorization?: string; each?: boolean } = {},
) {
  await page.goto(`${app.url}/w/${ws}/destinations`);
  await page.getByRole("button", { name: "Add destination" }).click();
  await page.getByRole("option", { name: /^Webhook/ }).click();
  await page.getByRole("button", { name: /^Called / }).click();
  await page.getByLabel("Name").fill(name);
  await page.getByLabel("URL").fill(url);
  if (secrets.signing) await page.getByLabel(/Signing secret/).fill(secrets.signing);
  if (secrets.authorization) await page.getByLabel(/^Authorization/).fill(secrets.authorization);
  if (secrets.each) await page.getByRole("switch", { name: "One event per request" }).click();
  await page.getByRole("button", { name: "Add to draft" }).click();
  await page.waitForURL(new RegExp(`/destinations/${name}$`));
}

// Done when the draft bar is gone, since a toast from an earlier publish may still show.
async function publish(page: Page) {
  await page.getByRole("button", { name: /^Publish/ }).click();
  // By element, as an open bar hides its region from the accessibility tree.
  await expect(page.locator('section[aria-label="Unpublished changes"]')).toHaveCount(0);
}

// Picks from a select menu. Under load the menu can open before it hears the pointer and drop
// the pick, and it hands focus back to its button as it closes. Both settle before going on.
async function choose(page: Page, trigger: Locator, option: string) {
  const menu = page.getByRole("listbox");
  await expect(async () => {
    if (!(await menu.count())) await trigger.click();
    await menu.getByRole("option", { name: option, exact: true }).click({ timeout: 2000 });
    await expect(menu).toHaveCount(0, { timeout: 1000 });
  }).toPass();
  await expect(trigger).toBeFocused();
}

// B226: events are picked, never typed.
async function pickEvent(page: Page, label: string, name: string) {
  await page.getByLabel(label).click();
  await page.getByPlaceholder("Search events").fill(name);
  await page.getByRole("option", { name: new RegExp(`^${name}`) }).click();
}

test("B142 the console shows only the workspaces the user belongs to, with their role in each", async ({ page }) => {
  const kim = await app.user("Kim");
  const other = await app.user("Other");
  const shop = await app.workspace("Kim's shop", [[kim, "owner"]]);
  await app.workspace("Kim's agency client", [[kim, "viewer"]]);
  const hidden = await app.workspace("Someone else's shop", [[other, "owner"]]);

  await signIn(page, kim);
  const rows = page.getByRole("list", { name: "Workspaces" }).getByRole("listitem");
  await expect(rows).toHaveText([/Kim's agency client\s*Viewer/, /Kim's shop\s*Owner/]);
  await expect(page.getByText("Someone else's shop")).toHaveCount(0);

  await page.goto(`${app.url}/w/${hidden}`);
  await expect(page).toHaveURL(`${app.url}/`);
  await page.goto(`${app.url}/w/${shop}/settings`);
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
});

test("B243 B244 someone with several workspaces sees which one needs them, and sets a tool up from the tools page", async ({
  page,
}) => {
  const kim = await app.user("Kim");
  const busy = await app.workspace("Busy shop", [[kim, "owner"]]);
  await app.workspace("Client shop", [[kim, "viewer"]]);
  const s = await app.sources(busy);
  await signIn(page, kim);
  const row = (name: string) =>
    page.getByRole("list", { name: "Workspaces" }).getByRole("listitem").filter({ hasText: name });
  await expect(row("Busy shop")).toContainText("Waiting for its first event");
  await s.fromServer([{ type: "track", event: "Signed Up", messageId: crypto.randomUUID(), userId: "u-1" }]);
  await app.work();
  await page.reload();
  await expect(row("Busy shop")).toContainText("Events arrive, but go to no tool yet");
  await expect(row("Busy shop")).toContainText("1last 24 hours");

  // From a tool straight into setting it up, in the one workspace they can change.
  await page.getByRole("link", { name: "Tools", exact: true }).click();
  await page.getByLabel("Search tools").fill("webhook");
  await page.getByRole("button", { name: /^Webhook/ }).click();
  await page.getByRole("link", { name: "Set up" }).click();
  await page.waitForURL(new RegExp(`/w/${busy}/destinations`));
  await page.getByRole("button", { name: /^Called / }).click();
  await page.getByLabel("Name").fill("orders");
  await page.getByLabel("URL").fill(vendor.url);
  await page.getByRole("button", { name: "Add to draft" }).click();
  await page.waitForURL(/\/destinations\/orders$/);
  await publish(page);
  await page.goto(`${app.url}/tools`);
  await expect(page.getByRole("region", { name: "In use" })).toContainText("Used by Busy shop");
});

test("B248 B251 B282 a business that sells both ways follows its leads to customers, and turns those waiting into an audience", async ({
  page,
}) => {
  const mia = await app.user("Mia");
  const ws = await app.workspace("Both ways", [[mia, "owner"]]);
  const s = await app.sources(ws);
  for (const [who, won] of [
    ["ann", true],
    ["bo", false],
  ] as const) {
    const v = await s.consent(["analytics", "marketing"]);
    const base = {
      anonymousId: v.anonymousId,
      context: {
        ...v.context,
        campaign: { source: "linkedin", medium: "paid_social", name: "cfo" },
        page: { url: "https://shop.example/pricing" },
      },
    };
    const id = () => crypto.randomUUID();
    await s.fromWeb(
      [
        { ...base, type: "page", messageId: id(), properties: { title: "Pricing" } },
        {
          ...base,
          type: "identify",
          messageId: id(),
          userId: who,
          traits: { email: `${who}@acme.example`, company: "Acme" },
        },
        { ...base, type: "track", event: "Lead Created", messageId: id(), userId: who },
      ],
      v.cookie,
    );
    await app.work();
    if (won)
      await s.fromServer([
        { type: "track", event: "Lead Qualified", messageId: id(), userId: who },
        {
          type: "track",
          event: "Deal Won",
          messageId: id(),
          userId: who,
          properties: { value: 9000, currency: "USD" },
        },
      ]);
  }
  await app.work();
  await signIn(page, mia);
  await page.goto(`${app.url}/w/${ws}/performance`);
  // A shop by default, which is told about its leads and shows them in one click.
  await expect(page.getByText("You're getting leads too.")).toBeVisible();
  await page.getByRole("button", { name: "Show leads" }).click();
  await page.getByRole("tab", { name: "Leads", exact: true }).click();
  await expect(page.getByRole("tab", { name: /^Won revenue/ })).toContainText("$9,000");
  await expect(page.getByRole("list", { name: "Channels" }).getByRole("listitem").first()).toContainText(
    "Paid social2 leads, 1 qualified, 1 won$9,000",
  );

  // B254: the weekly summary is seen before it is set up, and knows Discord from Slack.
  await page.getByRole("button", { name: "Get this weekly" }).click();
  await page.getByLabel("Slack or Discord channel").fill("https://discord.com/api/webhooks/1/secret-wxyz");
  await expect(page.getByText("This one is Discord.")).toBeVisible();
  await page.getByRole("button", { name: "Turn it on" }).click();
  await expect(page.getByLabel("Slack or Discord channel")).toHaveAttribute("placeholder", /^Discord, ends in wxyz/);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Sent Mondays" })).toBeVisible();

  // B282: leads can be people buying for themselves, so companies show once someone says they buy too.
  await expect(page.getByRole("link", { name: "Companies" })).toHaveCount(0);
  await page.goto(`${app.url}/w/${ws}/settings`);
  await page
    .getByRole("group", { name: /Who buys from you/ })
    .getByRole("checkbox", { name: /^Companies/ })
    .click();
  await page.getByRole("link", { name: "Companies" }).click();
  await expect(page.getByRole("list", { name: "Companies" }).getByRole("listitem").first()).toContainText(
    "Acme2 people",
  );

  await page.getByRole("link", { name: "Journeys" }).click();
  await page.getByRole("tab", { name: "Leads", exact: true }).click();
  await expect(page.getByText("1 person became a lead but hasn't been qualified yet.")).toBeVisible();
  await page.getByRole("link", { name: "Make an audience of them" }).click();
  await expect(page.getByLabel("Name")).toHaveValue("Became a lead, not qualified yet");
  await expect(page.getByText(/^1 person now/)).toBeVisible();

  // B253: an idea opens filled in and counted, and the ones nothing has arrived for aren't offered.
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("button", { name: /^Left a cart/ })).toHaveCount(0);
  await page.getByRole("button", { name: /^Customers/ }).click();
  await expect(page.getByLabel("Name")).toHaveValue("Customers");
  await expect(page.getByText(/^1 person now/)).toBeVisible();
  // B255: the rule in words, and a detail picked from what people have.
  await expect(page.getByText("Became a customer in the last 90 days")).toBeVisible();
  await page.getByLabel("Condition 1 kind").click();
  await page.getByRole("option", { name: "have a detail" }).click();
  await page.getByLabel("Condition 1 detail").click();
  await page.getByRole("option", { name: /^Company/ }).click();
  await page.getByLabel("Condition 1 value").click();
  await page.getByRole("option", { name: "Acme" }).click();
  await expect(page.getByText("Company is Acme")).toBeVisible();
  await expect(page.getByText(/^2 people now/)).toBeVisible();

  // B256
  await page.goto(`${app.url}/w/${ws}/events`);
  const table = page.getByRole("table", { name: "Recent events" });
  await expect(table.getByRole("row", { name: /Page view Pricing, from .* ann@acme\.example/ })).toBeVisible();
  await expect(table.getByRole("row", { name: /Deal Won \$9,000/ })).toBeVisible();
});

test("B124 a saved vendor secret shows only that it is set and its last four characters, and reaches the vendor", async ({
  page,
}) => {
  const mia = await app.user("Mia");
  const ws = await app.workspace("Secrets shop", [[mia, "owner"]]);
  const s = await app.sources(ws);
  const token = "Bearer tok_0123456789abcdefWXYZ";
  const answers: string[] = [];
  page.on("response", async (r) => r.url().includes("/api/") && answers.push(await r.text().catch(() => "")));

  await signIn(page, mia);
  await addWebhook(page, ws, "signed", vendor.url, { authorization: token });
  await expect(page.getByText(/Ends in WXYZ/)).toBeVisible();
  await page.reload();
  await expect(page.getByText(/Ends in WXYZ/)).toBeVisible();
  await publish(page);

  await s.fromServer([{ type: "track", event: "Signed Up", messageId: crypto.randomUUID(), userId: "u-1" }]);
  await app.work();
  expect(vendor.requests.at(-1)!.headers["authorization"]).toBe(token);
  expect(await page.content()).not.toContain(token);
  expect(answers.join("\n")).not.toContain(token);
});

test("B127 B230 a marketer sends a test to a webhook, then it posts one event per request", async ({ page }) => {
  const mia = await app.user("Mia");
  const ws = await app.workspace("Zap shop", [[mia, "owner"]]);
  const s = await app.sources(ws);
  await s.fromServer([{ type: "track", event: "Lead Created", messageId: crypto.randomUUID(), userId: "u-1" }]);
  await app.work();

  await signIn(page, mia);
  await addWebhook(page, ws, "zap", vendor.url, { each: true });
  await expect(page.locator("dt", { hasText: "One event per request" }).locator("+ dd")).toHaveText("Yes");
  await page.getByRole("button", { name: "Send test" }).click();
  await expect(page.getByText("Your URL took the test event")).toBeVisible();
  const test = vendor.requests.at(-1)!;
  expect(test.headers["x-olanva-test"]).toBe("true");
  expect(test.body).toMatchObject({ test: true, event: "Lead Created" });

  // One she picks from what came in, found by its name and seen by its amount.
  await s.fromServer([
    {
      type: "track",
      event: "Order Completed",
      messageId: crypto.randomUUID(),
      userId: "u-1",
      properties: { order_id: "Z-1", value: 40, currency: "USD" },
    },
    {
      type: "track",
      event: "Order Completed",
      messageId: crypto.randomUUID(),
      userId: "u-1",
      properties: { order_id: "Z-2", value: 75, currency: "USD" },
    },
  ]);
  await app.work();
  await page.reload();
  await page.getByRole("button", { name: "Choose which events" }).click();
  await choose(page, page.getByRole("combobox", { name: "Show" }), "Order Completed");
  const latest = page.getByRole("list", { name: "Events to test with" });
  await expect(latest.getByRole("listitem")).toHaveCount(2);
  await latest.getByRole("checkbox", { name: /\$75/ }).click();
  const sentBefore = vendor.requests.length;
  await page.getByRole("button", { name: "Send it as a test" }).click();
  await expect(page.getByText("Your URL took the test event")).toBeVisible();
  expect(vendor.requests.slice(sentBefore).map((r) => r.body)).toEqual([
    expect.objectContaining({ test: true, properties: expect.objectContaining({ order_id: "Z-2" }) }),
  ]);

  await publish(page);
  const ids = [crypto.randomUUID(), crypto.randomUUID()];
  await s.fromServer(ids.map((messageId) => ({ type: "track", event: "Order Completed", messageId, userId: "u-1" })));
  await app.work();
  const live = vendor.requests.slice(-2).map((r) => r.body);
  expect(live).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ event: "Order Completed", userId: "u-1" }),
      expect.objectContaining({ event: "Order Completed", userId: "u-1" }),
    ]),
  );
  expect(live.every((b) => !("batch" in b) && !("test" in b))).toBe(true);
});

test("B122 a new secret for a published destination waits in the draft until it is published", async ({ page }) => {
  const mia = await app.user("Mia");
  const ws = await app.workspace("Rotate shop", [[mia, "owner"]]);
  const s = await app.sources(ws);
  await signIn(page, mia);
  await addWebhook(page, ws, "crm", vendor.url, { authorization: "Bearer old-token-AAAA" });
  await publish(page);

  await page.getByRole("button", { name: "Edit" }).click();
  await page.getByLabel(/^Authorization/).fill("Bearer new-token-BBBB");
  await page.getByRole("button", { name: "Save to draft" }).click();
  await page.getByRole("button", { name: "Review changes" }).click();
  await expect(page.getByText("Saved credentials", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("dialog", { name: "Unpublished changes" }).getByText("Authorization", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("ends in BBBB", { exact: true })).toBeVisible();

  const send = async () => {
    await s.fromServer([{ type: "track", event: "Signed Up", messageId: crypto.randomUUID(), userId: "u-1" }]);
    await app.work();
    return vendor.requests.at(-1)!.headers["authorization"];
  };
  expect(await send()).toBe("Bearer old-token-AAAA");
  await publish(page);
  expect(await send()).toBe("Bearer new-token-BBBB");
});

test("B124 a secret changed before the first publish, or given again after removing the destination, is the one the vendor gets", async ({
  page,
}) => {
  const mia = await app.user("Mia");
  const ws = await app.workspace("Unpublished secret shop", [[mia, "owner"]]);
  const s = await app.sources(ws);
  await signIn(page, mia);
  await addWebhook(page, ws, "crm", vendor.url, { authorization: "Bearer first-AAAA" });
  await page.getByRole("button", { name: "Edit" }).click();
  await page.getByLabel(/^Authorization/).fill("Bearer second-BBBB");
  await page.getByRole("button", { name: "Save to draft" }).click();
  await expect(page.getByText(/Ends in BBBB/)).toBeVisible();

  await page.getByRole("button", { name: "Remove" }).first().click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Remove" }).click();
  await expect(page.getByRole("region", { name: "Unpublished changes" })).toHaveCount(0);
  await addWebhook(page, ws, "crm", vendor.url, { authorization: "Bearer third-CCCC" });
  await publish(page);

  await s.fromServer([{ type: "track", event: "Signed Up", messageId: crypto.randomUUID(), userId: "u-1" }]);
  await app.work();
  expect(vendor.requests.at(-1)!.headers["authorization"]).toBe("Bearer third-CCCC");
});

test("B203 in the console an event rule renames an event, and an event not listed is not sent", async ({ page }) => {
  const mia = await app.user("Mia");
  const ws = await app.workspace("Rules shop", [[mia, "owner"]]);
  const s = await app.sources(ws);
  await signIn(page, mia);
  await addWebhook(page, ws, "orders", vendor.url);

  await pickEvent(page, "Event to add", "Order Completed");
  // Adding an event while the rename saves keeps both. The save is held until the pick is done.
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  await page.route("**/draft", async (route) => {
    if (route.request().method() === "PUT") await held;
    await route.continue();
  });
  await page.getByLabel("Name Order Completed arrives as").fill("purchase");
  await pickEvent(page, "Event to add", "Signed Up");
  const saved = page.waitForResponse((r) => r.url().endsWith("/draft") && r.request().method() === "PUT");
  release();
  await saved;
  await expect(page.getByLabel("Name Signed Up arrives as")).toBeVisible();
  // B226: a listed event is marked, and page views and identifies are offered.
  await page.getByLabel("Event to add").click();
  await page.getByPlaceholder("Search events").fill("Signed Up");
  await expect(page.getByRole("option", { name: /Signed Up\s*Already listed/ })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  await page.getByPlaceholder("Search events").fill("identify");
  await expect(page.getByRole("option", { name: "Gave their details" })).toBeVisible();
  await page.getByPlaceholder("Search events").fill("Page views");
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("Path for page")).toBeVisible();
  await expect(page.getByRole("cell", { name: "Page views" })).toBeVisible();
  await expect(page.getByLabel("Name Order Completed arrives as")).toHaveValue("purchase");
  await page.getByLabel("Every other event").click();
  await page.getByRole("option", { name: "Not sent" }).click();
  await publish(page);

  const before = vendor.requests.length;
  const id = () => crypto.randomUUID();
  await s.fromServer([
    { type: "track", event: "Order Completed", messageId: id(), userId: "u-1" },
    { type: "track", event: "Product Viewed", messageId: id(), userId: "u-1" },
  ]);
  await app.work();
  const sent = vendor.requests
    .slice(before)
    .flatMap((r) => (r.body as { batch: { event?: string }[] }).batch.map((e) => e.event));
  expect(sent).toEqual(["purchase"]);
});

test("B217 LinkedIn added in the console gets each event its rule names, with the email hashed", async ({ page }) => {
  const mia = await app.user("Mia");
  const ws = await app.workspace("LinkedIn shop", [[mia, "owner"]]);
  const s = await app.sources(ws);
  await signIn(page, mia);
  await page.goto(`${app.url}/w/${ws}/destinations`);
  await page.getByRole("button", { name: "Add destination" }).click();
  await page.getByRole("option", { name: /^LinkedIn/ }).click();
  await page.getByLabel("Access token").fill("AQ".padEnd(40, "x"));
  await page.getByLabel("Conversion rules").fill("Order Completed: 104012");
  await page.getByRole("button", { name: "Add to draft" }).click();
  await page.waitForURL(/\/destinations\/linkedin$/);
  await publish(page);

  const before = vendor.requests.length;
  const { context } = await s.consent(["analytics", "marketing"]);
  const id = () => crypto.randomUUID();
  await s.fromServer([
    {
      type: "track",
      event: "Order Completed",
      messageId: id(),
      userId: "u-1",
      traits: { email: "Ann@Shop.Example" },
      properties: { revenue: 20, currency: "USD" },
      context,
    },
    {
      type: "track",
      event: "Product Viewed",
      messageId: id(),
      userId: "u-1",
      traits: { email: "Ann@Shop.Example" },
      context,
    },
  ]);
  await app.work();
  const got = vendor.requests.slice(before).filter((r) => r.path === "/rest/conversionEvents");
  const elements = got.flatMap(
    (r) => (r.body as { elements: { conversion: string; conversionValue: unknown; user: unknown }[] }).elements,
  );
  expect(elements).toEqual([
    expect.objectContaining({
      conversion: "urn:lla:llaPartnerConversion:104012",
      conversionValue: { currencyCode: "USD", amount: "20" },
      user: {
        userIds: [
          { idType: "SHA256_EMAIL", idValue: "6a0bf011a1fc1e9a8add1728704b8ddb5d9d2701ae295a65452d9f1f1cf91be5" },
        ],
      },
    }),
  ]);
});

test("B213 B226 a marketer picks the events an engagement tool gets", async ({ page }) => {
  const mia = await app.user("Mia");
  const ws = await app.workspace("Klaviyo shop", [[mia, "owner"]]);
  await signIn(page, mia);
  await page.goto(`${app.url}/w/${ws}/destinations`);
  await page.getByRole("button", { name: "Add destination" }).click();
  await page.getByRole("option", { name: /^Klaviyo/ }).click();
  await page.getByLabel("Private API key").fill("pk_".padEnd(40, "x"));
  await page.getByRole("button", { name: "Add to draft" }).click();
  await page.waitForURL(/\/destinations\/klaviyo$/);
  await expect(page.getByText("No events go to Klaviyo.")).toBeVisible();
  await pickEvent(page, "Event to send", "Order Completed");
  await expect(page.getByLabel("Name Order Completed arrives as")).toBeVisible();
  await page.getByLabel("Event to send").click();
  await page.getByPlaceholder("Search events").fill("Order Completed");
  await expect(page.getByRole("option", { name: /Order Completed\s*Already listed/ })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
});

test("B232 a marketer picks the Snapchat name an event arrives as, and Snap gets only events it has a name for", async ({
  page,
}) => {
  const mia = await app.user("Mia");
  const ws = await app.workspace("Snap shop", [[mia, "owner"]]);
  const s = await app.sources(ws);
  await signIn(page, mia);
  await page.goto(`${app.url}/w/${ws}/destinations`);
  await page.getByRole("button", { name: "Add destination" }).click();
  await page.getByRole("option", { name: /^Snapchat/ }).click();
  await page.getByLabel("Pixel id").fill("a1b2c3d4-e5f6-7890");
  await page.getByLabel("Access token").fill("snap".padEnd(40, "x"));
  await page.getByRole("button", { name: "Add to draft" }).click();
  await page.waitForURL(/\/destinations\/snapchat$/);
  await pickEvent(page, "Event to add", "Lead Created");
  await choose(page, page.getByLabel("Name Lead Created arrives as"), "SIGN_UP");
  await expect(page.getByLabel("Name Lead Created arrives as")).toHaveText("SIGN_UP");
  await publish(page);

  const before = vendor.requests.length;
  const { context } = await s.consent(["analytics", "marketing"]);
  const id = () => crypto.randomUUID();
  await s.fromServer([
    {
      type: "track",
      event: "Lead Created",
      messageId: id(),
      userId: "u-1",
      traits: { email: "ann@shop.example" },
      context,
    },
    {
      type: "track",
      event: "Order Completed",
      messageId: id(),
      userId: "u-1",
      traits: { email: "ann@shop.example" },
      properties: { revenue: 20, currency: "USD" },
      context,
    },
    {
      type: "track",
      event: "Order Refunded",
      messageId: id(),
      userId: "u-1",
      traits: { email: "ann@shop.example" },
      context,
    },
  ]);
  await app.work();
  const got = vendor.requests.slice(before).filter((r) => r.path.startsWith("/v3/a1b2c3d4-e5f6-7890/events"));
  const names = got.flatMap((r) => (r.body as { data: { event_name: string }[] }).data.map((e) => e.event_name));
  expect(names.sort()).toEqual(["PURCHASE", "SIGN_UP"]);
});

test("B150 B227 in the console an approver other than the author reviews each changed field and approves, and an author with no one else to approve is told why", async ({
  browser,
}) => {
  const mia = await app.user("Mia");
  const ana = await app.user("Ana");
  const ws = await app.workspace(
    "Approval shop",
    [
      [mia, "owner", true],
      [ana, "marketer", true],
    ],
    { approvals: "all" },
  );

  const author = await browser.newPage();
  await signIn(author, ana);
  await addWebhook(author, ws, "hook", vendor.url);
  // B227: the author is told who can approve it.
  await expect(author.getByText(/Waiting for \S+ to approve/)).toBeVisible();
  await expect(author.getByRole("button", { name: /^Approve/ })).toHaveCount(0);
  await expect(author.getByRole("button", { name: /^Publish/ })).toBeDisabled();

  const approver = await browser.newPage();
  await signIn(approver, mia);
  await approver.goto(`${app.url}/w/${ws}`);
  await approver.getByRole("button", { name: "Review changes" }).click();
  await expect(
    approver.getByRole("dialog", { name: "Unpublished changes" }).getByText("URL", { exact: true }),
  ).toBeVisible();
  await expect(approver.getByText(vendor.url, { exact: true })).toBeVisible();
  await approver.getByRole("button", { name: "Approve 1 change" }).click();
  await expect(approver.getByText(/Approved by/)).toBeVisible();

  await author.reload();
  await publish(author);

  // Alone, an author who is also an approver is told why Publish stays off.
  const solo = await app.user("Solo");
  const own = await app.workspace("Solo shop", [[solo, "owner", true]], { approvals: "all" });
  const page = await browser.newPage();
  await signIn(page, solo);
  await addWebhook(page, own, "hook", vendor.url);
  await expect(page.getByText("You made this change, so someone else approves it.", { exact: false })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Publish/ })).toBeDisabled();
});

test("B234 an event's page says why a destination got no copy of it", async ({ page }) => {
  const mia = await app.user("Mia");
  const ws = await app.workspace("Quiet shop", [[mia, "owner"]]);
  const s = await app.sources(ws);
  await signIn(page, mia);
  await addWebhook(page, ws, "picky", vendor.url);
  await pickEvent(page, "Event to add", "Signed Up");
  await choose(page, page.getByLabel("Every other event"), "Not sent");
  await publish(page);

  const id = crypto.randomUUID();
  await s.fromServer([{ type: "track", event: "Order Completed", messageId: id, userId: "u-1" }]);
  await app.work();
  await addWebhook(page, ws, "late", vendor.url);
  await publish(page);

  await page.goto(`${app.url}/w/${ws}/events/${id}`);
  const row = (name: string) => page.getByRole("listitem").filter({ has: page.getByText(name, { exact: true }) });
  await expect(row("picky").getByText("Not sent")).toBeVisible();
  await expect(row("picky").getByText("This event isn't one it sends.")).toBeVisible();
  await expect(row("late").getByText("It was published after this event arrived.")).toBeVisible();
});

test("B34 the console shows, for one event, each copy and each destination's status, payload and answer", async ({
  page,
}) => {
  const mia = await app.user("Mia");
  const ws = await app.workspace("Event shop", [[mia, "owner"]]);
  const s = await app.sources(ws);
  await signIn(page, mia);
  await addWebhook(page, ws, "hook", vendor.url);
  await addWebhook(page, ws, "down", "http://127.0.0.1:9/in");
  await publish(page);

  const id = crypto.randomUUID();
  await s.fromWeb([{ type: "track", event: "Order Completed", messageId: id, anonymousId: "a-1" }]);
  await s.fromServer([
    {
      type: "track",
      event: "Order Completed",
      messageId: id,
      userId: "u-1",
      context: { ip: "203.0.113.9", userAgent: "UA" },
    },
  ]);
  await app.work();

  await page.goto(`${app.url}/w/${ws}/events`);
  await page.getByRole("link", { name: "Order Completed" }).first().click();
  await expect(page).toHaveURL(new RegExp(`/events/${id}$`));
  await expect(page.getByText(/^From (web|api)/)).toHaveCount(2);
  const hook = page.getByRole("listitem").filter({ has: page.getByText("hook", { exact: true }) });
  await expect(hook.getByText("Sent", { exact: true })).toBeVisible();
  await hook.getByText("What was sent and the answer").click();
  await expect(hook.getByText('"status": 200')).toBeVisible();
  // B132: the vendor's message, the field it names and the fix.
  const down = page.getByRole("listitem").filter({ has: page.getByText("down", { exact: true }) });
  await expect(down.getByText("Trying again", { exact: true })).toBeVisible();
  await expect(down.getByText(/could not reach 127\.0\.0\.1:9/)).toBeVisible();
  await expect(down.getByText("Field: url")).toBeVisible();
  await expect(page.getByText("because another copy of this event was delivered").first()).toBeVisible();
});

test("B152 publishing a draft whose base is no longer published is refused, and the console offers to rebase it", async ({
  page,
}) => {
  const mia = await app.user("Mia");
  const ws = await app.workspace("Rebase shop", [[mia, "owner"]]);
  await signIn(page, mia);
  await addWebhook(page, ws, "one", vendor.url);
  await publish(page);
  await addWebhook(page, ws, "two", vendor.url);
  await publish(page);
  await addWebhook(page, ws, "three", vendor.url);

  // A rollback publishes a new version under the draft.
  await page.goto(`${app.url}/w/${ws}/history`);
  await page.getByRole("button", { name: "Go back to this" }).click();
  await page.getByLabel("Reason").fill("two was a mistake");
  await page.getByRole("button", { name: "Go back", exact: true }).click();
  await expect(page.getByText("Version 1 is live again, as version 3")).toBeVisible();

  await page.getByRole("button", { name: "Review changes" }).click();
  await expect(page.getByText(/Version 3 went live after this draft started/)).toBeVisible();
  await expect(page.getByRole("button", { name: /^Publish/ })).toBeDisabled();
  await page.getByRole("button", { name: "Bring in the live version" }).click();
  await expect(page.getByText("Your draft now has the live version")).toBeVisible();
  await publish(page);
  await page.goto(`${app.url}/w/${ws}/destinations`);
  await expect(page.getByRole("link", { name: /Webhook/ })).toHaveText([/one/, /three/]);
});

test("B223 a marketer discards one unpublished change, then the rest, and the bar goes away", async ({ page }) => {
  const mia = await app.user("Mia");
  const ws = await app.workspace("Discard shop", [[mia, "owner"]]);
  await signIn(page, mia);
  // A tool that isn't listed leads to the webhook, shaped in the field mapping.
  await page.goto(`${app.url}/w/${ws}/destinations`);
  await page.getByRole("button", { name: "Add destination" }).click();
  await page.getByPlaceholder("Search tools").fill("Quora");
  await expect(page.getByText("Quora isn't listed yet.")).toBeVisible();
  await page.getByRole("button", { name: "Send by webhook" }).click();
  await expect(page.getByLabel("URL")).toBeVisible();
  await page.keyboard.press("Escape");
  await addWebhook(page, ws, "one", vendor.url);
  await publish(page);
  await addWebhook(page, ws, "two", vendor.url);
  await addWebhook(page, ws, "three", vendor.url);
  const bar = page.getByRole("region", { name: "Unpublished changes" });
  await expect(bar).toContainText("2 unpublished changes");
  await bar.getByRole("button", { name: "Review changes" }).click();
  const open = page.getByRole("dialog", { name: "Unpublished changes" });

  await open.getByRole("button", { name: /^Discard .*two/ }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Discard" }).click();
  await expect(page.getByText(/^Discarded .*two/)).toBeVisible();
  await expect(open).toContainText("1 unpublished change");

  await page.goto(`${app.url}/w/${ws}/destinations`);
  await expect(page.getByRole("link", { name: /Webhook/ })).toHaveText([/one/, /three/]);
  await bar.getByRole("button", { name: "Review changes" }).click();
  await open.getByRole("button", { name: /^Discard .*three/ }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Discard" }).click();
  await expect(bar).toHaveCount(0);
  await expect(page.getByRole("link", { name: /Webhook/ })).toHaveText([/one/]);
});

test("B174 once complete, the checklist leaves home and an item that stops being true comes back as a warning", async ({
  page,
}) => {
  const mia = await app.user("Mia");
  const ws = await app.workspace("Checklist shop", [[mia, "owner"]]);
  const s = await app.sources(ws);
  await signIn(page, mia);
  await page.goto(`${app.url}/w/${ws}`);
  await expect(page.getByRole("heading", { name: "Set up tracking" })).toBeVisible();

  const id = crypto.randomUUID();
  const v = await s.consent(["analytics"]);
  await s.fromWeb(
    [
      { type: "page", messageId: crypto.randomUUID(), anonymousId: v.anonymousId, context: v.context },
      {
        type: "identify",
        messageId: crypto.randomUUID(),
        anonymousId: v.anonymousId,
        traits: { email: "ann@shop.example" },
        context: v.context,
      },
      { type: "track", event: "Order Completed", messageId: id, anonymousId: v.anonymousId, context: v.context },
    ],
    v.cookie,
  );
  await s.fromServer([
    {
      type: "track",
      event: "Order Completed",
      messageId: id,
      userId: "u-1",
      context: { ip: "203.0.113.9", userAgent: "UA" },
    },
  ]);
  // The consent answer counts once a consent banner is chosen.
  await page.goto(`${app.url}/w/${ws}/consent`);
  const chosen = page.waitForResponse((r) => r.url().endsWith("/draft") && r.request().method() === "PUT");
  await page.getByLabel("Where the answer comes from").click();
  await page.getByRole("option", { name: "Olanva's banner, or our own" }).click();
  await chosen;
  await addWebhook(page, ws, "hook", vendor.url);
  await publish(page);
  await app.work();

  await page.goto(`${app.url}/w/${ws}`);
  await expect(page.getByText("Setup is complete")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Set up tracking" })).toHaveCount(0);
  await expect(page.getByText("Everything is working. Nothing needs you.")).toBeVisible();

  app.advance(2 * 3_600_000);
  try {
    await page.reload();
    await expect(page.getByText("Setup is complete")).toBeVisible();
    await expect(
      page.getByRole("list", { name: "Needs a look" }).getByText("No page events in the last hour."),
    ).toBeVisible();
  } finally {
    app.advance(-2 * 3_600_000);
  }
});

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

test("B258 a destination says what its tool gets in the tool's own names, and consent which tools a yes lets through", async ({
  page,
}) => {
  const mia = await app.user("Mia");
  const ws = await app.workspace("Pin shop", [[mia, "owner"]]);
  const s = await app.sources(ws);
  await s.fromServer(
    ["Order Completed", "Lead Qualified"].map((event) => ({
      type: "track",
      event,
      messageId: crypto.randomUUID(),
      userId: "u-1",
    })),
  );
  await app.work();
  await signIn(page, mia);
  await putDraft(page, ws, {
    v: 1,
    destinations: {
      pins: { module: "pinterest", enabled: true, purposes: ["marketing"], settings: { adAccountId: "123" } },
    },
  });

  await page.goto(`${app.url}/w/${ws}/destinations/pins`);
  const gets = page.getByRole("list", { name: "What Pinterest gets" }).getByRole("listitem");
  await expect(gets.filter({ hasText: "Order Completed" })).toContainText("checkout");
  // Pinterest takes only its own names, so an event it has none for never gets there.
  await expect(gets.filter({ hasText: "Lead Qualified" })).toContainText("Not sent");

  await page.goto(`${app.url}/w/${ws}/consent`);
  await expect(page.getByRole("list", { name: "Marketing lets through" })).toContainText("Pinterest (pins)");
  await expect(page.getByRole("list", { name: "Analytics lets through" })).not.toContainText("Pinterest");
});

test("B262 B263 a marketer sees which tool didn't get an event and why, sends it again, and switches it off for one tool", async ({
  page,
}) => {
  const mia = await app.user("Mia");
  const ws = await app.workspace("Flow shop", [[mia, "owner"]]);
  const s = await app.sources(ws);
  const event = (name: string, i: number) => ({
    type: "track",
    event: name,
    messageId: crypto.randomUUID(),
    userId: `u-${i}`,
  });
  await signIn(page, mia);
  await addWebhook(page, ws, "crm", vendor.url);
  await publish(page);
  vendor.respond({ status: 400, body: { error: "no such field" } });
  await s.fromServer([event("Order Completed", 1)]);
  await app.work();
  await s.fromServer([event("Order Completed", 2), event("Signed Up", 2)]);
  await app.work();

  await page.goto(`${app.url}/w/${ws}/flow`);
  await expect(page.getByRole("list", { name: "Needs a look" })).toContainText(
    "Webhook didn't take 1 of 2 Order Completed.",
  );
  const square = page.getByRole("button", { name: /^Order Completed to Webhook/ });
  await expect(square).toHaveAccessibleName("Order Completed to Webhook, 1 got there, 1 failed");
  await square.click();
  const sheet = page.getByRole("dialog");
  await expect(sheet.getByRole("region", { name: "What became of them" })).toContainText("1 of 2 got there");
  await sheet.getByRole("button", { name: "Try Webhook's failed ones again" }).click();
  await expect(page.getByText("Sending Webhook's failed ones again")).toBeVisible();
  await app.replay();
  // The page looks again by itself.
  await expect(sheet.getByRole("region", { name: "What became of them" })).toContainText("2 of 2 got there", {
    timeout: 20_000,
  });

  await sheet.getByRole("switch").click();
  await expect(sheet.getByRole("switch")).not.toBeChecked();
  await page.keyboard.press("Escape");
  await expect(square).toHaveAccessibleName("Order Completed to Webhook, Not sent");
  await expect(page.getByRole("button", { name: /^Signed Up to Webhook/ })).toHaveAccessibleName(
    "Signed Up to Webhook, 1 got there",
  );
  await publish(page);
  const before = vendor.requests.length;
  await s.fromServer([event("Order Completed", 3), event("Signed Up", 3)]);
  await app.work();
  expect(vendor.requests.slice(before).flatMap((r) => r.body.batch.map((e: { event: string }) => e.event))).toEqual([
    "Signed Up",
  ]);
});

test("B264 a marketer uploads store sales, sees whom they match before bringing them in, and writes one down", async ({
  page,
}) => {
  const mia = await app.user("Mia");
  const ws = await app.workspace("Till shop", [[mia, "owner"]]);
  const s = await app.sources(ws);
  const v = await s.consent(["analytics", "marketing"]);
  const context = { ...v.context, clickIds: { gclid: "G-1" }, page: { url: "https://shop.example/" } };
  await s.fromWeb(
    [
      { type: "page", messageId: crypto.randomUUID(), anonymousId: v.anonymousId, context },
      {
        type: "identify",
        messageId: crypto.randomUUID(),
        anonymousId: v.anonymousId,
        traits: { email: "ann@shop.example" },
        context,
      },
    ],
    v.cookie,
  );
  await app.work();
  await signIn(page, mia);
  await page.goto(`${app.url}/w/${ws}/offline`);
  await page.getByRole("button", { name: /^Upload a spreadsheet/ }).click();
  const dialog = page.getByRole("dialog");
  // Sold a moment from now on another clock would be before the click, so the sale is now.
  const now = new Date().toISOString();
  await dialog.getByLabel("CSV file").setInputFiles({
    name: "till.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(
      `Receipt,Customer email,Sold on,Total\nA-1,ann@shop.example,${now},"$1,084.00"\nA-2,new@shop.example,${now},20\nA-3,nobody,${now},5\n`,
    ),
  });
  await expect(dialog.getByLabel("Column with the email")).toHaveText("Customer email");
  await expect(dialog.getByLabel("Column with the amount")).toHaveText("Total");
  await dialog.getByRole("button", { name: "Check it" }).click();
  await expect(dialog.getByText("Say where these sales happened.")).toBeVisible();
  await dialog.getByRole("radio", { name: "In a store" }).click();
  await dialog.getByRole("button", { name: "Check it" }).click();
  await expect(dialog.getByText("Say whether your ad tools may learn of these people.")).toBeVisible();
  await dialog.getByLabel("Yes, they all agreed to marketing").click();
  await dialog.getByRole("button", { name: "Check it" }).click();
  await expect(dialog.getByRole("heading", { name: "2 sales ready to bring in" })).toBeVisible();
  const found = dialog.getByRole("list", { name: "What we found" });
  await expect(found).toContainText("1 of 2 are people we know");
  await expect(found).toContainText("1 of 2 clicked an ad first");
  await expect(found).toContainText("1 from Google");
  await dialog.getByText("See which").click();
  await expect(dialog.getByRole("list", { name: "Rows with problems" })).toContainText(
    'Row 4, "nobody" is not an email address',
  );
  await dialog.getByRole("button", { name: "Bring in 2 sales" }).click();
  await expect(dialog.getByText("2 sales brought in")).toBeVisible();
  await dialog.getByRole("button", { name: "See them" }).click();
  await app.work();

  await page.getByRole("button", { name: /^Write one down/ }).click();
  await dialog.getByLabel("Their email or phone").fill("ann@shop.example");
  await dialog.getByLabel("How much?").fill("16");
  await dialog.getByLabel("No, or I haven't asked").click();
  await dialog.getByRole("button", { name: "Save the sale" }).click();
  await expect(page.getByText(/^Saved\. They/)).toBeVisible();
  await app.work();
  await page.reload();
  const chain = page.getByRole("list", { name: "From sale back to ad" });
  await expect(chain.getByRole("listitem").first()).toContainText("$1,120, 2 in a store, 1 by phone");
  await expect(chain.getByRole("listitem").nth(1)).toContainText("Visited your site first");
  await expect(page.getByRole("list", { name: "Brought in before" })).toContainText("till.csv");
});

test("B272 a marketer adds a platform's costs from its export, writes a podcast's down, and sees both on Performance", async ({
  page,
}) => {
  const mia = await app.user("Mia");
  const ws = await app.workspace("Cost shop", [[mia, "owner"]]);
  const s = await app.sources(ws);
  const v = await s.consent(["analytics", "marketing"]);
  const context = {
    ...v.context,
    page: { url: "https://shop.example/?utm_source=bing&utm_medium=cpc&utm_campaign=Boots" },
  };
  const mine = { anonymousId: v.anonymousId, context };
  await s.fromWeb(
    [
      { type: "page", messageId: crypto.randomUUID(), ...mine },
      {
        type: "track",
        event: "Order Completed",
        messageId: crypto.randomUUID(),
        ...mine,
        properties: { order_id: "c1", value: 120, currency: "USD" },
      },
    ],
    v.cookie,
  );
  await app.work();
  const day = (ago: number) => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);
  await signIn(page, mia);
  await page.goto(`${app.url}/w/${ws}/performance`);
  await page.getByRole("link", { name: "Add ad costs" }).click();
  await page.getByRole("button", { name: "Upload a file from Microsoft Ads" }).click();
  const dialog = page.getByRole("dialog");
  // Written as UTF-16 with tabs, and its own total, with no day.
  const text = "Report\r\nCampaign\tSpend\tClicks\r\nBoots\t30.00\t12\r\nTotal\t30.00\t12\r\n";
  await dialog.getByLabel("CSV file").setInputFiles({
    name: "bing.csv",
    mimeType: "text/csv",
    buffer: Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]),
  });
  await expect(dialog.getByText("Which days does it cover?")).toBeVisible();
  await dialog.getByLabel("First day").fill(day(2));
  await dialog.getByLabel("Last day").fill(day(0));
  await expect(dialog.getByText("$30 on 1 campaign")).toBeVisible();
  await expect(dialog.getByRole("combobox", { name: "Currency of the file" })).toHaveText("USD");
  await dialog.getByRole("button", { name: "See why" }).click();
  await expect(dialog.getByRole("list", { name: "Rows left out" })).toContainText("Row 4, a total of the other rows");
  await dialog.getByRole("button", { name: "Add these costs" }).click();
  await expect(dialog.getByText("1 campaign over 3 days added")).toBeVisible();
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("list", { name: "Ad platforms" }).getByRole("listitem").first()).toContainText(
    /Microsoft Ads.*\$30/,
  );

  await page.getByRole("button", { name: "Write one down" }).click();
  await dialog.getByLabel("What was it for?").fill("anna-podcast");
  await dialog.getByLabel("What did it cost?").fill("50");
  await dialog.getByLabel("First day").fill(day(1));
  await dialog.getByLabel("Last day").fill(day(1));
  await dialog.getByRole("button", { name: "Save the cost" }).click();
  await expect(page.getByRole("list", { name: "Costs you added" })).toContainText("anna-podcast");

  await page.getByRole("link", { name: "See what they gave back" }).click();
  const ads = page.getByRole("list", { name: "Ad campaigns" });
  await expect(ads.getByRole("listitem").filter({ hasText: "Boots" })).toContainText("4.0x");
  await expect(ads).toContainText("anna-podcast");
  await expect(page.getByText("You spent $80 on ads, and they brought $120.")).toBeVisible();
  await page.getByRole("link", { name: "Ad costs" }).last().click();
  await page.getByRole("button", { name: "Remove anna-podcast" }).click();
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(page.getByRole("list", { name: "Costs you added" })).not.toContainText("anna-podcast");
});

test("B270 a file whose dates read two ways asks which day it is before anything goes in", async ({ page }) => {
  const mia = await app.user("Mia");
  const ws = await app.workspace("Date shop", [[mia, "owner"]]);
  await signIn(page, mia);
  await page.goto(`${app.url}/w/${ws}/offline`);
  await page.getByRole("button", { name: /^Upload a spreadsheet/ }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("CSV file").setInputFiles({
    name: "till.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("Email,Date,Amount\nann@shop.example,03/04/2026,20\n"),
  });
  await dialog.getByRole("radio", { name: "In a store" }).click();
  await dialog.getByLabel("No, or I haven't asked").click();
  await dialog.getByRole("button", { name: "Check it" }).click();
  await expect(dialog.getByText("Which day is 03/04/2026?")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Bring in 1 sale" })).toBeDisabled();
  await dialog.getByRole("radio", { name: "3 April 2026" }).click();
  await expect(dialog.getByText("all on Apr 3, 2026")).toBeVisible();
  await dialog.getByRole("button", { name: "Bring in 1 sale" }).click();
  await expect(dialog.getByText("1 sale brought in")).toBeVisible();
});

test("B265 a marketer says what they report in, gives a rate the bank lacks, and says what a silent source charges in", async ({
  page,
}) => {
  const mia = await app.user("Mia");
  const ws = await app.workspace("World shop", [[mia, "owner"]]);
  const s = await app.sources(ws);
  const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  await asSystem(app.t.db, (tx) =>
    tx
      .insert(fxRates)
      .values(
        [
          ["USD", "1.10"],
          ["MYR", "4.40"],
        ].map(([currency, perEur]) => ({ currency: currency!, perEur: perEur!, day: yesterday })),
      )
      .onConflictDoNothing(),
  );
  const buy = (value: number, currency?: string) => ({
    type: "track",
    event: "Order Completed",
    messageId: crypto.randomUUID(),
    userId: crypto.randomUUID(),
    properties: { value, ...(currency && { currency }) },
  });
  await s.fromServer([buy(100, "USD"), buy(50, "USD"), buy(44, "MYR"), buy(1_000_000, "VND"), buy(88)]);
  await app.work();
  await signIn(page, mia);
  await page.goto(`${app.url}/w/${ws}/performance`);
  const sales = page.getByRole("tab", { name: /^Sales/ });
  // Read as dollars until someone says: 100 + 50 + 11 + 88.
  await expect(sales).toContainText("$249");
  await expect(page.getByText("Do you report in US dollars?")).toBeVisible();
  await expect(page.getByText("1 order worth ₫1,000,000 isn't in your sales.")).toBeVisible();
  await expect(page.getByText("1 order came with no currency.")).toBeVisible();

  await page.getByRole("link", { name: "Choose another" }).click();
  const choose = async (label: string, name: string) => {
    await page.getByRole("combobox", { name: label }).click();
    await page.getByLabel("Search currencies").fill(name);
    await page
      .getByRole("option", { name: new RegExp(name) })
      .first()
      .click();
    await expect(page.getByLabel("Search currencies")).toHaveCount(0);
  };
  // WebKit's own list of currencies has no plural for it.
  await choose("What api charges in", "Malaysian Ringgit");
  await expect(page.getByText(/^api charges in Malaysian ringgits? when an order doesn't say/)).toBeVisible();
  await choose("What you report in", "Malaysian Ringgit");
  await expect(page.getByText(/^You report in Malaysian ringgits?/)).toBeVisible();
  await page.getByRole("button", { name: "Set a rate for VND" }).click();
  await page.getByLabel("What is one worth?").fill("0.0002");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("table", { name: "Exchange rates" }).getByRole("row", { name: /^VND/ })).toContainText(
    "MYR 0.0002",
  );

  // 400 + 200 + 44 + 200 + 88
  await page.goto(`${app.url}/w/${ws}/performance`);
  await expect(sales).toContainText("RM 932");
  await expect(page.getByText(/isn't in your sales|came with no currency|Do you report in/)).toHaveCount(0);
});

test("B259 a campaign link is counted where it said it would be, and B260 its numbers download as a spreadsheet no cell of which is a formula", async ({
  page,
}) => {
  const mia = await app.user("Mia");
  const ws = await app.workspace("Link shop", [[mia, "owner"]]);
  const s = await app.sources(ws);
  await signIn(page, mia);
  const buys = async (url: string) => {
    const v = await s.consent(["analytics", "marketing"]);
    const base = { anonymousId: v.anonymousId, context: { ...v.context, page: { url } } };
    await s.fromWeb(
      [
        { type: "page", messageId: crypto.randomUUID(), ...base },
        {
          type: "track",
          event: "Order Completed",
          messageId: crypto.randomUUID(),
          ...base,
          properties: { order_id: crypto.randomUUID(), revenue: 20, currency: "USD" },
        },
      ],
      v.cookie,
    );
  };

  await page.goto(`${app.url}/w/${ws}/links`);
  const made = page.getByRole("region", { name: "Your link" });
  await page.getByLabel("Which page should it open?").fill("elsewhere.example/sale?size=m&utm_source=old#top");
  await expect(page.getByText("None of your sources cover elsewhere.example")).toBeVisible();
  await page.getByRole("radio", { name: "Meta ad" }).click();
  await page.getByLabel("What's the campaign called?").fill("Spring Sale!");
  await expect(made).toContainText("Paid social");
  const link =
    "https://elsewhere.example/sale?size=m&utm_source=facebook&utm_medium=paid_social&utm_campaign=spring-sale#top";
  await expect(made.getByTestId("link")).toHaveText(link);
  await expect(made.getByRole("img", { name: "QR code for the link" })).toBeVisible();

  await buys(link);
  await buys("https://shop.example/?utm_source=x&utm_medium=social&utm_campaign=%3DHYPERLINK(1)");
  // A tag nothing can decode is shown as it was written, and breaks nothing.
  await buys("https://shop.example/?utm_source=x&utm_medium=social&utm_campaign=100%");
  await app.work();
  await page.goto(`${app.url}/w/${ws}/performance`);
  await expect(page.getByRole("list", { name: "Campaigns" })).toContainText("Paid social, 1 visitor");
  await page.getByRole("button", { name: "Share", exact: true }).click();
  const file = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: "Campaigns", exact: true }).click();
  const rows = (await readFile(await (await file).path(), "utf8")).split("\r\n");
  expect(rows).toContain("spring-sale,Paid social,1,1,20");
  expect(rows).toContain("'=HYPERLINK(1),Social,1,1,20");
  expect(rows).toContain("100%,Social,1,1,20");
});

test("B136 publishing a draft whose preview has issues asks first and shows their count, and B126 shows both payloads", async ({
  page,
}) => {
  const mia = await app.user("Mia");
  const ws = await app.workspace("Preview shop", [[mia, "owner"]]);
  const s = await app.sources(ws);
  await signIn(page, mia);
  const api = (method: string, path: string, data?: unknown) =>
    page.request.fetch(`${app.url}/api/v1/w/${ws}${path}`, { method, data: data ?? {}, headers: { origin: app.url } });
  const draft = async (config: unknown) =>
    api("PUT", "/draft", { config, revision: (await (await api("GET", "/draft")).json()).revision });
  const ph = { module: "posthog", settings: { host: new URL(vendor.url).origin, apiKey: "phc_test" } };
  await draft({ v: 1, destinations: { ph } });
  await api("POST", "/publish");
  // PostHog takes ids of up to 200 bytes. This one is 300.
  await s.fromWeb([
    { type: "track", event: "Order Completed", messageId: crypto.randomUUID(), userId: "é".repeat(150) },
  ]);
  await app.work();
  await draft({ v: 1, destinations: { ph: { ...ph, events: { "Order Completed": { as: "purchase" } } } } });

  await page.goto(`${app.url}/w/${ws}`);
  const bar = page.getByRole("region", { name: "Unpublished changes" });
  await bar.getByRole("button", { name: "Review changes" }).click();
  const open = page.getByRole("dialog", { name: "Unpublished changes" });
  await open.getByText("1 issue").click();
  await expect(open.getByLabel("Published payload for Order Completed")).toContainText('"event": "Order Completed"');
  await expect(open.getByLabel("Draft payload for Order Completed")).toContainText('"event": "purchase"');
  await open.getByRole("button", { name: /^Publish/ }).click();
  await expect(
    open.getByText("1 event in the preview would be refused by the tool and not sent. Publish anyway?"),
  ).toBeVisible();
  await open.getByRole("button", { name: "Publish with 1 issue" }).click();
  await expect(page.locator('section[aria-label="Unpublished changes"]')).toHaveCount(0);
});

test("B138 in the console an override sets a field from the event with a transform, and a field D21 does not allow is refused by name", async ({
  page,
}) => {
  const mia = await app.user("Mia");
  const ws = await app.workspace("Override shop", [[mia, "owner"]]);
  const s = await app.sources(ws);
  await signIn(page, mia);
  await addWebhook(page, ws, "orders", vendor.url);
  await pickEvent(page, "Event to add", "Order Completed");

  await page.getByRole("button", { name: "Overrides for Order Completed" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Add field rule" }).click();
  await dialog.getByLabel("Rule 1: vendor field").fill("properties.total");
  await dialog.getByLabel("Rule 1: event field").fill("properties.total_cents");
  await dialog.getByLabel("Rule 1: transform", { exact: true }).click();
  await page.getByRole("option", { name: "Divide by" }).click();
  await dialog.getByLabel("Rule 1: transform value").fill("100");
  await dialog.getByRole("button", { name: "Add", exact: true }).click();
  await expect(dialog.getByText("Divide by 100")).toBeVisible();
  const saved = page.waitForResponse((r) => r.url().endsWith("/draft") && r.request().method() === "PUT");
  await dialog.getByRole("button", { name: "Save to draft" }).click();
  expect((await saved).status()).toBe(200);
  await expect(page.getByRole("button", { name: "Overrides for Order Completed" })).toHaveText("Overrides (1)");
  await publish(page);

  await s.fromServer([
    {
      type: "track",
      event: "Order Completed",
      messageId: crypto.randomUUID(),
      userId: "u-1",
      properties: { total_cents: 1999 },
    },
  ]);
  await app.work();
  expect(vendor.requests.at(-1)!.body.batch[0].properties).toMatchObject({ total: 19.99, total_cents: 1999 });

  await page.getByRole("button", { name: "Overrides for Order Completed" }).click();
  await dialog.getByLabel("Rule 1: event field").fill("window.secret");
  const refused = page.waitForResponse((r) => r.url().endsWith("/draft") && r.request().method() === "PUT");
  await dialog.getByRole("button", { name: "Save to draft" }).click();
  expect((await refused).status()).toBe(422);
  await expect(page.getByText(/fields\.0\.from/)).toBeVisible();
});

test("connecting Meta shows where each setting comes from and checks the token against Meta", async ({ page }) => {
  const mia = await app.user("Mia");
  const ws = await app.workspace("Meta shop", [[mia, "owner"]]);
  await signIn(page, mia);
  await page.goto(`${app.url}/w/${ws}/destinations`);
  await page.getByRole("button", { name: "Add destination" }).click();
  await page.getByRole("option", { name: /^Meta(?! custom)/ }).click();
  await expect(page.getByRole("region", { name: "Where to find Meta's settings" })).toContainText(
    "Generate access token",
  );
  await page.getByLabel("Pixel id").fill("1234567890");
  await page.getByLabel("Access token").fill("EAAB".padEnd(30, "q"));
  vendor.respond({ status: 200, body: { id: "1234567890", name: "Shop pixel" } });
  await page.getByRole("button", { name: "Add to draft" }).click();
  await expect(page.getByText("Connected to the dataset Shop pixel")).toBeVisible();

  vendor.respond({
    status: 400,
    body: { error: { message: "Error validating access token: Session has expired", code: 190 } },
  });
  await page.getByRole("button", { name: "Check connection" }).click();
  await expect(page.getByText(/Session has expired.*Generate a new access token/)).toBeVisible();
});

// The way to an event's own page, set up from nothing.
async function trackNew(page: Page, name: string, how: RegExp) {
  await page.getByRole("button", { name: "Track something" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Something else").fill(name);
  await dialog.getByRole("button", { name: "Next" }).click();
  await dialog.getByRole("button", { name: how }).click();
  return dialog;
}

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
  await page.getByRole("button", { name: "Add Quote Sent to your list" }).click();
  await expect(list.getByRole("listitem").filter({ hasText: "Quote Sent" })).toContainText("Solved when you publish");
  await page.getByRole("button", { name: "Add it", exact: true }).click();
  await expect(page.getByRole("heading", { name: /on your list$/ })).toHaveCount(0);
  await publish(page);
  await page.reload();
  await expect(list.getByRole("listitem").filter({ hasText: "revenue" })).toBeVisible();
  await expect(list).not.toContainText("Quote Sent");
});

// The draft as an engineer's script would set it, through the signed-in console's session.
const putDraft = (page: Page, ws: string, config: object) =>
  page.evaluate(
    async ([ws, config]) => {
      const { revision } = await (await fetch(`/api/v1/w/${ws}/draft`)).json();
      return (
        await fetch(`/api/v1/w/${ws}/draft`, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ config, revision }),
        })
      ).status;
    },
    [ws, config] as const,
  );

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

test("B189 a connected app shows its webhook address, what arrived and what was turned away, and can alert when it goes quiet", async ({
  page,
}) => {
  const mia = await app.user("Mia");
  const ws = await app.workspace("Forms shop", [[mia, "owner"]]);
  await signIn(page, mia);
  await page.goto(`${app.url}/w/${ws}/sources`);
  await page.getByRole("button", { name: "Add source" }).first().click();
  // An app that isn't listed leads to its webhook.
  await page.getByPlaceholder("Search sources").fill("Jotform");
  await expect(page.getByText("Jotform isn't listed yet.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Connect by webhook" })).toBeVisible();
  await page.getByPlaceholder("Search sources").fill("signs");
  await page.getByRole("option", { name: /An app that signs its webhooks/ }).click();
  await page.getByLabel("Name", { exact: true }).fill("forms");
  await page.getByLabel("Signing secret", { exact: true }).fill("whsec-forms");
  await page.getByLabel("Signature header", { exact: true }).fill("x-signature");
  await page.getByLabel("Event name", { exact: true }).fill("Form Submitted");
  await page.getByLabel("Id field", { exact: true }).fill("id");
  await page.getByLabel("Email field", { exact: true }).fill("email");
  await page.getByRole("button", { name: "Connect" }).click();
  await page.waitForURL(/\/sources\/[0-9a-f-]+$/);

  const address = await page.getByRole("textbox", { name: "Webhook address" }).inputValue();
  expect(address).toMatch(/^https:\/\/collect\.shop\.example\/v1\/hooks\/[0-9a-f-]+$/);
  await expect(page.getByText("Nothing has arrived yet.")).toBeVisible();
  const body = JSON.stringify({ id: "r1", email: "ann@shop.example" });
  expect((await app.hook(address, {}, body)).status).toBe(401);
  expect(
    (await app.hook(address, { "x-signature": createHmac("sha256", "whsec-forms").update(body).digest("hex") }, body))
      .status,
  ).toBe(200);

  await page.reload();
  await expect(page.getByText(/^Last good webhook/)).toBeVisible();
  await expect(page.getByRole("list", { name: "Received per day" })).toContainText("2");
  await expect(page.getByRole("list", { name: "Rejections" })).toContainText("unsigned");

  await page.getByRole("button", { name: "Change settings" }).click();
  await page.getByLabel("Event name", { exact: true }).fill("Lead Captured");
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(
    page.getByRole("region", { name: "Settings" }).getByText("Lead Captured", { exact: true }),
  ).toBeVisible();

  await page.goto(`${app.url}/w/${ws}/health`);
  await page.getByRole("button", { name: "Add an alert" }).click();
  await page.getByRole("radio", { name: "My site or an app goes quiet" }).click();
  await page.getByRole("combobox", { name: "Source", exact: true }).click();
  await page.getByRole("option", { name: "forms" }).click();
  await page.getByRole("button", { name: "Add the alert" }).click();
  await expect(page.getByRole("list", { name: "Alerts" })).toContainText("Nothing comes from forms for a day");
});

test("B340 a booking tool is connected with no key, counts as an event picked from a list, and shows what it counted", async ({
  page,
}) => {
  const mia = await app.user("Mia");
  const ws = await app.workspace("Clinic", [[mia, "owner"]]);
  await signIn(page, mia);
  await page.goto(`${app.url}/w/${ws}/sources?add=calendly`);
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Connect Calendly" })).toBeVisible();
  await expect(dialog.getByRole("combobox", { name: "Counts as" })).toHaveText("Lead Created");
  await dialog.getByRole("button", { name: "Connect", exact: true }).click();
  await page.waitForURL(/\/sources\/[0-9a-f-]+$/);
  await expect(page.getByRole("link", { name: "Read its code" })).toHaveAttribute("href", /\/integrations\/calendly$/);
  // It runs with a website's tag, so it says so while there is none.
  await expect(page.getByRole("heading", { name: "Add your website first" })).toBeVisible();

  const { sdk, fromWeb } = await app.sources(ws, "https://clinic.example");
  await page.reload();
  await expect(page.getByRole("heading", { name: "None counted yet" })).toBeVisible();
  await expect(page.getByText("Watching clinic.example.")).toBeVisible();
  const via = page.url().split("/").pop()!;
  expect(await sdk()).toContain(via);
  const booked = (id: string, by: string) => ({
    type: "track",
    event: "Lead Created",
    messageId: id,
    anonymousId: id,
    properties: { form: "acme/30min" },
    context: { via: by, consent: { purposes: ["necessary", "analytics"] } },
  });
  // A page can name any source it likes. Only one of the workspace's own is believed.
  expect(
    (await fromWeb([booked("b1", via), booked("b2", via), booked("b3", "0192f0c4-7d3e-7b1a-9c2d-3e4f5a6b7c8d")]))
      .status,
  ).toBe(200);
  await page.reload();
  await expect(page.getByRole("heading", { name: "2 in 30 days" })).toBeVisible();
  await page.getByRole("button", { name: "Change settings" }).click();
  await page.getByRole("combobox", { name: "Counts as" }).click();
  await page.getByRole("option", { name: /^Signed Up/ }).click();
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByRole("region", { name: "Settings" }).getByText("Signed Up", { exact: true })).toBeVisible();

  // B345: stopping for a while is offered before removing.
  await page.getByRole("button", { name: "Remove it" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Pause it instead" }).click();
  await expect(page.getByRole("heading", { name: /^Paused/ })).toBeVisible();
  expect(await sdk()).not.toContain(via);
  await page.getByRole("button", { name: "Resume" }).click();
  await expect(page.getByRole("heading", { name: "Pause or remove" })).toBeVisible();
  expect(await sdk()).toContain(via);

  await page.getByRole("button", { name: "Remove it" }).click();
  await expect(page.getByRole("list", { name: "What changes" })).toContainText("You can put it back at any time.");
  await page.getByRole("alertdialog").getByRole("button", { name: "Remove" }).click();
  await page.waitForURL(/\/sources$/);
  expect(await sdk()).not.toContain(via);
  // B342: with no key to lose, it can be put back as it was.
  await page.getByRole("button", { name: "Removed (1)" }).click();
  await page.getByRole("list", { name: "Removed sources" }).getByRole("button", { name: "Put it back" }).click();
  await expect(page.getByRole("list", { name: "Sources", exact: true })).toContainText("calendly");
  expect(await sdk()).toContain(via);
});

test("B354 an owner connects WhatsApp Business with a secret and a word of their own, and gets the address to paste", async ({
  page,
}) => {
  const mia = await app.user("Mia");
  const ws = await app.workspace("Kitchens", [[mia, "owner"]]);
  await signIn(page, mia);
  await page.goto(`${app.url}/w/${ws}/sources?add=whatsapp-business`);
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("App secret", { exact: true }).fill("app-secret");
  await dialog.getByLabel("Verify token", { exact: true }).fill("a-long-word");
  await expect(dialog.getByRole("combobox", { name: "A chat counts as" })).toHaveText("Lead Created");
  await dialog.getByRole("button", { name: "Connect", exact: true }).click();
  await page.waitForURL(/\/sources\/[0-9a-f-]+$/);
  const address = new URL(await page.getByRole("textbox", { name: "Webhook address" }).inputValue());
  const hello = await app.ask(`${address.pathname}?hub.mode=subscribe&hub.verify_token=a-long-word&hub.challenge=42`);
  expect([hello.status, await hello.text()]).toEqual([200, "42"]);
});

test("B343 a marketer gives each site its own pixel by unticking where the other's events come from", async ({
  page,
}) => {
  const mia = await app.user("Mia");
  const ws = await app.workspace("Two brands", [[mia, "owner"]]);
  const { web } = await app.sources(ws, "https://north.example");
  await asSystem(app.t.db, (tx) =>
    tx
      .update(sources)
      .set({ origins: ["https://north.example", "https://www.south.example"] })
      .where(eq(sources.id, web.sourceId)),
  );
  await signIn(page, mia);
  await addWebhook(page, ws, "hook", "https://hooks.north.example/in");
  const from = page.getByRole("list", { name: "Where from" });
  await expect(from.getByRole("checkbox")).toHaveCount(3);
  await from.getByRole("checkbox", { name: "south.example" }).click();
  await expect(page.getByText(/^Only what comes from these/)).toBeVisible();
  const saved = () =>
    page.evaluate(async (w) => (await (await fetch(`/api/v1/w/${w}/draft`)).json()).config.destinations.hook.from, ws);
  await expect.poll(saved).toEqual(["site:north.example", "source:api"]);
  await from.getByRole("checkbox", { name: "south.example" }).click();
  await expect.poll(saved).toBeUndefined();
});

test("B189 a CRM read on a schedule shows its last good read and why the last one failed", async ({ page }) => {
  const mia = await app.user("Mia");
  const ws = await app.workspace("CRM shop", [[mia, "owner"]]);
  await signIn(page, mia);
  await page.goto(`${app.url}/w/${ws}/sources`);
  await page.getByRole("button", { name: "Add source" }).first().click();
  await page.getByRole("option", { name: /HubSpot Read/ }).click();
  await page.getByLabel("Name", { exact: true }).fill("crm");
  await page.getByLabel("Access token", { exact: true }).fill("pat-old");
  await page.getByRole("button", { name: "Connect" }).click();
  await page.waitForURL(/\/sources\/[0-9a-f-]+$/);
  await expect(page.getByText(/^Not read yet/)).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Webhook address" })).toHaveCount(0);

  await app.pull(async () => new Response(JSON.stringify({ message: "expired" }), { status: 401 }));
  await page.reload();
  await expect(page.getByRole("alert")).toContainText("HubSpot refused the access token");

  await app.pull(
    async (input) =>
      new Response(JSON.stringify(String(input).includes("/account-info/") ? { portalId: 111 } : { results: [] }), {
        status: 200,
      }),
  );
  await page.reload();
  await expect(page.getByText(/^Last good read/)).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("B188 a marketer maps a CSV file's columns, previews its rows with their issues and imports them on confirm", async ({
  page,
}) => {
  const mia = await app.user("Mia");
  const ws = await app.workspace("List shop", [[mia, "marketer"]]);
  await signIn(page, mia);
  await page.goto(`${app.url}/w/${ws}/sources`);
  await page.getByRole("button", { name: "Add source" }).first().click();
  await page.getByRole("option", { name: /A CSV file/ }).click();
  const csv =
    'Email,Plan,"Signed up"\nann@shop.example,gold,2026-11-02\nnot-an-email,silver,2026-11-03\nbo@shop.example,bronze,2026-11-04\n';
  await page
    .getByLabel("CSV file")
    .setInputFiles({ name: "people.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  await expect(page.getByLabel("What Email holds")).toHaveText("Email");
  await expect(page.getByLabel("Name for Plan")).toHaveValue("Plan");
  await page.getByLabel("Name for Plan").fill("plan");
  await page.getByLabel("What Signed up holds").click();
  await page.getByRole("option", { name: "Leave out" }).click();

  // With no consent column and no basis, the preview says what is missing.
  await page.getByRole("button", { name: "Preview" }).click();
  await expect(
    page.getByText("Name a consent column or declare the basis these people are contacted on"),
  ).toBeVisible();
  await page.getByLabel("Where consent comes from").click();
  await page.getByRole("option", { name: "Legitimate interest" }).click();
  await page.getByRole("checkbox", { name: "marketing" }).check();
  await page.getByRole("button", { name: "Preview" }).click();

  const table = page.getByRole("table", { name: "Preview" });
  await expect(table.getByRole("row")).toHaveCount(4);
  await expect(table.getByRole("row").nth(2)).toContainText('Email: "not-an-email" is not an email address');
  await expect(page.getByRole("alert").filter({ hasText: "1 row can't be imported" })).toBeVisible();
  await page.getByRole("button", { name: "Import 2 rows" }).click();
  await expect(page.getByText("2 rows imported, 1 skipped.")).toBeVisible();

  await app.work();
  const profile = await page.request.get(`${app.url}/api/v1/w/${ws}/profiles?email=ann@shop.example`);
  expect((await profile.json()).profile.traits.plan.value).toBe("gold");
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

test("B90 B92 B94 a privacy user exports and erases a person from the console, and sees each destination's answer", async ({
  page,
}) => {
  const pia = await app.user("Pia");
  const mia = await app.user("Mia");
  const ws = await app.workspace("Erase shop", [
    [pia, "privacy"],
    [mia, "marketer"],
  ]);
  const s = await app.sources(ws);
  await s.fromServer([
    { type: "identify", messageId: crypto.randomUUID(), userId: "u-jo", traits: { email: "jo@shop.example" } },
  ]);
  await app.work();

  // Not a marketer's to do.
  await signIn(page, mia);
  await expect(page.getByRole("link", { name: "Privacy" })).toHaveCount(0);
  await page.context().clearCookies();
  await signIn(page, pia);
  await page.goto(`${app.url}/w/${ws}/privacy`);
  await expect(page.getByText("No requests yet.")).toBeVisible();

  await page.getByLabel("Email").fill("jo@shop.example");
  await page.getByRole("button", { name: "Export their data" }).click();
  const rows = page.getByRole("table").getByRole("row");
  await expect(rows.filter({ hasText: "Export by email" })).toContainText("Running");
  await app.privacy();
  await expect(rows.filter({ hasText: "Export by email" })).toContainText("1 event", { timeout: 10_000 });
  const download = page.waitForEvent("download");
  await rows.filter({ hasText: "Export by email" }).getByRole("button", { name: "Download, once" }).click();
  const file = JSON.parse(
    await (await (await download).createReadStream()).toArray().then((b) => Buffer.concat(b).toString()),
  );
  expect(file.traits).toEqual([expect.objectContaining({ name: "email", value: "jo@shop.example" })]);
  await expect(rows.filter({ hasText: "Export by email" })).toContainText("Downloaded. Ask again for a new copy.");

  await page.getByLabel("Email").fill("jo@shop.example");
  await page.getByRole("button", { name: "Erase this person" }).click();
  await expect(page.getByRole("alertdialog")).toContainText("This cannot be undone.");
  await page.getByRole("button", { name: "Erase", exact: true }).click();
  const erased = rows.filter({ hasText: "Erase by email" });
  await expect(erased).toContainText("Running");
  await app.privacy();
  await expect(erased).toContainText("Profile erased, 2 identifiers suppressed", { timeout: 10_000 });
  // The table never shows who it was.
  await expect(page.getByRole("table")).not.toContainText("jo@shop.example");
});

test("B106 an owner adds a warehouse, sees what it loaded, and loads the hours again", async ({ page }) => {
  const wes = await app.user("Wes");
  const ws = await app.workspace("Warehouse shop", [[wes, "owner"]]);
  const s = await app.sources(ws);
  const pg = await freshWarehouseDatabase();
  try {
    await signIn(page, wes);
    await page.goto(`${app.url}/w/${ws}/destinations`);
    await page.getByRole("button", { name: "Add destination" }).click();
    await expect(page.getByRole("group", { name: "Warehouses" })).toBeVisible();
    await page.getByRole("option", { name: /^Postgres/ }).click();
    await page.getByRole("button", { name: /^Called / }).click();
    await page.getByLabel("Name").fill("dw");
    await page.getByLabel("Connection URL").fill(pg.url);
    await page.getByRole("button", { name: "Add to draft" }).click();
    await page.waitForURL(/\/destinations\/dw$/);
    await publish(page);

    const v = await s.consent(["analytics"]);
    await s.fromWeb(
      [
        {
          type: "track",
          event: "Order Completed",
          messageId: crypto.randomUUID(),
          anonymousId: v.anonymousId,
          context: v.context,
          properties: { total: 30 },
        },
      ],
      v.cookie,
    );
    await app.work();
    await app.warehouses();
    await page.reload();
    const loading = page.getByRole("region", { name: "Loading" });
    await expect(loading.getByText("Events in it")).toBeVisible();
    await expect(loading.locator("dd").first()).toHaveText("1");

    await loading.getByRole("button", { name: "Load again" }).click();
    await expect(page.getByText("Loading 1 files again.")).toBeVisible();
    await app.warehouses();
    expect(await pg.query("select total from olanva.order_completed")).toEqual([{ total: 30 }]);
  } finally {
    await pg.drop();
  }
});

test("B114 B118 B222 a marketer builds an audience, counts it before saving, and sees who is in it once published", async ({
  page,
}) => {
  const mia = await app.user("Mia");
  const ws = await app.workspace("Audience shop", [[mia, "owner"]]);
  const s = await app.sources(ws);
  const order = (who: string, i: number) => ({
    type: "track",
    event: "Order Completed",
    messageId: crypto.randomUUID(),
    userId: who,
    properties: { total: 20 + i },
  });
  await s.fromServer([
    { type: "identify", messageId: crypto.randomUUID(), userId: "u-jo", traits: { email: "jo@shop.example" } },
    order("u-jo", 1),
    order("u-jo", 2),
    order("u-bo", 1),
    order("u-max", 1),
    order("u-max", 2),
  ]);
  await app.work();

  await signIn(page, mia);
  await page.goto(`${app.url}/w/${ws}/audiences`);
  await expect(page.getByText("No audiences yet")).toBeVisible();
  await page.getByRole("button", { name: "New audience" }).first().click();
  const builder = page.getByRole("dialog", { name: "New audience" });
  await builder.getByLabel("Name").fill("Repeat buyers");
  await page.getByLabel("Condition 1 event").click();
  await page.getByPlaceholder("Search events").fill("Order Completed");
  await page.keyboard.press("Enter");
  await page.getByLabel("Condition 1 how often").click();
  await page.getByRole("option", { name: "at least", exact: true }).click();
  await page.getByLabel("Condition 1 number").fill("2");
  await page.getByLabel("Condition 1 days").fill("30");
  // B114: Jo and Max, and only Jo has an email.
  await expect(page.getByRole("status")).toHaveText(
    "2 people now. 50% have an email or phone an ad platform can match.",
  );

  await builder.getByRole("button", { name: "Add to draft" }).click();
  const list = page.getByRole("list", { name: "Audiences" });
  await expect(list).toContainText("Bought twice or more in the last 30 days");
  // B118: a draft, with no members until it is published.
  await expect(list).toContainText("Not published yet.");
  await app.audiences();
  await publish(page);
  await app.audiences();
  await page.reload();
  // B222: the count opens who is in it, and each person opens their profile.
  await page.getByRole("button", { name: /^See the 2 members of Repeat buyers, counted/ }).click();
  const members = page.getByRole("list", { name: "Members of Repeat buyers" });
  await expect(members.getByRole("link")).toHaveText([/u-max|jo@shop\.example/, /u-max|jo@shop\.example/]);
  await members.getByRole("link", { name: /jo@shop\.example/ }).click();
  await expect(page.getByRole("heading", { name: "jo@shop.example" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Repeat buyers" })).toBeVisible();
});

test("B224 B229 a marketer adds their website, gets the tag, and sees the first visit tick, with each source's activity in the list", async ({
  page,
}) => {
  const mia = await app.user("Mia");
  const ws = await app.workspace("Moving shop", [[mia, "owner"]]);
  await signIn(page, mia);
  // An old link to the Settings tab lands on Sources.
  await page.goto(`${app.url}/w/${ws}/settings?tab=sources`);
  await expect(page.getByRole("heading", { name: "Sources", level: 1 })).toBeVisible();
  await expect(page.getByText("No sources yet")).toBeVisible();
  await page.getByRole("button", { name: "Add source" }).click();
  await page.getByRole("option", { name: /Your website/ }).click();
  await page.getByLabel("Site address").fill("shop.example");
  await page.getByRole("button", { name: "Add website" }).click();
  await page.waitForURL(/\/sources\/[0-9a-f-]+$/);
  await expect(page.getByRole("heading", { name: "Get it on your site" })).toBeVisible();
  await expect(page.getByLabel("Tag", { exact: true })).toContainText("/_e/v1/sdk.js?k=wk_");
  await expect(page.getByText(/^Waiting\. Open your site/)).toBeVisible();

  // B229: a site that can't pass /_e/ on collects through its own subdomain instead.
  await page.getByRole("button", { name: "My site can't do this" }).click();
  await expect(page.getByLabel("Subdomain", { exact: true })).toHaveValue("collect.shop.example");
  await page.getByRole("button", { name: "Use this subdomain" }).click();
  await expect(page.getByText("collect.shop.example points to Olanva")).toBeVisible();
  await expect(page.getByText("CNAME", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Tag", { exact: true })).toContainText("https://collect.shop.example/v1/sdk.js?k=wk_");
  await page.getByRole("button", { name: "Switch back to /_e/" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Switch back" }).click();
  await expect(page.getByLabel("Tag", { exact: true })).toContainText('src="/_e/v1/sdk.js?k=wk_');

  // A page view from the site ticks every step without a reload.
  const key = (await page.getByLabel("Tag", { exact: true }).textContent())!.match(/k=(wk_[\w-]+)/)![1]!;
  await app.batch(key, "https://shop.example", [{ type: "page", messageId: crypto.randomUUID(), anonymousId: "a1" }]);
  await app.work();
  await expect(page.getByRole("heading", { name: "On your site", exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("list", { name: "Setup steps" }).getByRole("img", { name: "Done" })).toHaveCount(3);

  // B45: local phone numbers, by country name.
  await page.getByRole("combobox", { name: "Country for local numbers" }).click();
  await page.getByPlaceholder("Search countries").fill("united kingdom");
  await page.getByRole("option", { name: "United Kingdom" }).click();
  await expect(page.getByText("Local numbers from web are read as United Kingdom")).toBeVisible();

  await page.getByRole("link", { name: "Sources" }).first().click();
  await expect(page.getByRole("list", { name: "Sources" }).getByRole("listitem")).toContainText([
    "webshop.example1 event in the last day",
  ]);

  // A server's secret shows once, and not after a reload.
  await page.getByRole("button", { name: "Add source" }).click();
  await page.getByRole("option", { name: /Your server/ }).click();
  await page.getByRole("button", { name: "Add server" }).click();
  await expect(page.getByText("Copy the secret now")).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Secret" })).toHaveValue(/\S{20,}/);
  await page.reload();
  await expect(page.getByRole("textbox", { name: "Write key" })).toHaveValue(/^wk_/);
  await expect(page.getByText("Copy the secret now")).toHaveCount(0);
});

test("B225 B226 the events list shows older events on request and filters on the server, by an event picked from those that arrived", async ({
  page,
}) => {
  const mia = await app.user("Mia");
  const ws = await app.workspace("Busy shop", [[mia, "owner"]]);
  const s = await app.sources(ws);
  await s.fromServer([
    { type: "track", event: "Order Completed", messageId: crypto.randomUUID(), userId: "first-buyer" },
    ...Array.from({ length: 60 }, (_, i) => ({
      type: "track",
      event: "Product Viewed",
      messageId: crypto.randomUUID(),
      userId: `u${i}`,
    })),
  ]);
  await app.work();
  await signIn(page, mia);
  await page.goto(`${app.url}/w/${ws}/events`);
  const rows = page.getByRole("table", { name: "Recent events" }).getByRole("row");
  await expect(rows).toHaveCount(51);
  await page.getByRole("button", { name: "Show older events" }).click();
  await expect(rows).toHaveCount(62);
  await expect(page.getByRole("button", { name: "Show older events" })).toHaveCount(0);

  // The order is past the first page, and the filter still finds it.
  await page.reload();
  await page.getByRole("combobox", { name: "Event" }).click();
  await page.getByRole("option", { name: "Order Completed" }).click();
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(1)).toContainText("first-buyer");

  // B226: an alert watches an event picked from those known, never a typed name.
  await page.goto(`${app.url}/w/${ws}/health`);
  await page.getByRole("button", { name: "Add an alert" }).click();
  await page.getByRole("radio", { name: "Orders, or anything else, slow down or jump" }).click();
  await page.getByRole("combobox", { name: "Event" }).click();
  await page.getByPlaceholder("Search events").fill("Order Complet");
  await expect(page.getByRole("option", { name: /Order Completed\s*1 in 30 days/ })).toBeVisible();
  await page.getByPlaceholder("Search events").fill("Refund Issued");
  await expect(page.getByText("No event by that name.")).toBeVisible();
});

test("B214 a marketer finds a person by any identifier and sees what they did, and an event links to its person", async ({
  page,
}) => {
  const mia = await app.user("Mia");
  const ws = await app.workspace("Profile shop", [[mia, "owner"]]);
  const s = await app.sources(ws);
  const v = await s.consent(["analytics", "marketing"]);
  const base = { anonymousId: v.anonymousId, context: v.context };
  await s.fromWeb(
    [
      {
        ...base,
        type: "identify",
        messageId: crypto.randomUUID(),
        traits: { email: "ann.lee@shop.example", first_name: "Ann", last_name: "Lee" },
      },
      {
        ...base,
        type: "track",
        event: "Order Completed",
        messageId: crypto.randomUUID(),
        properties: { revenue: 80, currency: "USD" },
        context: { ...v.context, page: { search: "?utm_source=google&utm_medium=cpc&utm_campaign=brand" } },
      },
    ],
    v.cookie,
  );
  await s.fromServer([
    { type: "identify", messageId: crypto.randomUUID(), userId: "cus_41", traits: { email: "ann.lee@shop.example" } },
  ]);
  await app.work();

  await signIn(page, mia);
  await page.goto(`${app.url}/w/${ws}/profiles`);
  // The list opens on the people seen lately.
  const ann = page.getByRole("list", { name: "People" }).getByRole("listitem").filter({ hasText: "Ann Lee" });
  await expect(ann).toContainText("Paid search, brand");
  await expect(ann).toContainText("$80");
  await page.getByRole("tab", { name: "Spent the most" }).click();
  await expect(ann).toContainText("$80");
  await page.getByLabel("Find a person").fill("nobody@shop.example");
  await page.getByLabel("Find a person").press("Enter");
  await expect(page.getByText("No one found for nobody@shop.example")).toBeVisible();
  await page.getByLabel("Find a person").fill("ann l");
  await page.getByLabel("Find a person").press("Enter");
  await expect(page.getByText("1 person matching ann l")).toBeVisible();
  await expect(ann).toBeVisible();
  await page.getByLabel("Find a person").fill("cus_41");
  await page.getByLabel("Find a person").press("Enter");
  await expect(page.getByRole("heading", { name: "Ann Lee" })).toBeVisible();
  await expect(page.getByRole("list", { name: "Activity" })).toContainText("BoughtOnce");
  await expect(page.getByLabel("What they're worth")).toContainText(/Spent\$80.*Order1.*First came byPaid search/);
  await expect(page.getByText("ann.lee@shop.example").first()).toBeVisible();
  await expect(page.getByText("First visit").locator("..")).toContainText("google, cpcCampaign brand");

  // B249: their visit, by the campaign that brought them.
  const visit = page.getByRole("list", { name: "Visits" }).getByRole("listitem").first();
  await expect(visit).toContainText("Came from Paid search, brand");
  await visit.getByRole("link", { name: /^Bought/ }).click();
  await expect(page.getByRole("region", { name: "What brought them" })).toContainText("Paid searchCampaign brand");
  await page.getByRole("link", { name: /^Visitor / }).click();
  await expect(page.getByRole("heading", { name: "Ann Lee" })).toBeVisible();
});

test("B276 an owner sees visits turned away from a new address, and adds it from Home in two clicks", async ({
  page,
}) => {
  const mia = await app.user("Mia");
  const ws = await app.workspace("Moved shop", [[mia, "owner"]]);
  const s = await app.sources(ws);
  const moved = { origin: "https://www.shop.example", host: "www.shop.example" };
  expect(
    (
      await app.batch(s.web.writeKey, moved.origin, [
        { type: "page", messageId: crypto.randomUUID(), anonymousId: "a1" },
      ])
    ).status,
  ).toBe(403);
  await signIn(page, mia);
  await page.goto(`${app.url}/w/${ws}`);
  const item = page
    .getByRole("list", { name: "Needs a look" })
    .getByRole("listitem")
    .filter({ hasText: "aren't counted" });
  await expect(item).toContainText(moved.host);
  await item.getByRole("link", { name: "Add it" }).click();
  await page.getByRole("button", { name: `Add ${moved.host}` }).click();
  await expect(page.getByText(`Visits to ${moved.host} count from now on`)).toBeVisible();
  const list = page.getByRole("list", { name: "Addresses" });
  await expect(list.getByRole("listitem")).toHaveCount(2);
  await expect(page.getByRole("list", { name: "Turned away" })).toHaveCount(0);
  await list.getByRole("button", { name: `Remove ${moved.host}` }).click();
  await page.getByRole("button", { name: "Remove", exact: true }).last().click();
  await expect(list.getByRole("listitem")).toHaveCount(1);
});

test("B278 B279 B280 a marketer joins a customer who is here twice, takes apart two who shared an email, and undoes it", async ({
  page,
}) => {
  const mia = await app.user("Mia");
  const ws = await app.workspace("Twice shop", [[mia, "marketer"]]);
  const s = await app.sources(ws);
  const order = (id: string, userId: string, value: number) => ({
    type: "track",
    event: "Order Completed",
    messageId: crypto.randomUUID(),
    userId,
    properties: { order_id: id, value, currency: "USD" },
  });
  await s.fromServer([
    {
      type: "identify",
      messageId: crypto.randomUUID(),
      userId: "acc_1",
      traits: { email: "grace@shop.example", name: "Grace Tan" },
    },
    order("G-1", "acc_1", 80),
    {
      type: "identify",
      messageId: crypto.randomUUID(),
      userId: "acc_2",
      traits: { email: "grace@shop.example", name: "Grace Tan" },
    },
    order("G-2", "acc_2", 20),
  ]);
  await app.work();
  await signIn(page, mia);
  await page.goto(`${app.url}/w/${ws}/profiles`);
  await expect(page.getByText("1 person may be here twice.")).toBeVisible();
  await page.getByRole("link", { name: "Take a look" }).click();
  const pair = page.getByRole("list", { name: "Could be the same person" }).getByRole("listitem");
  await expect(pair).toContainText("Both used grace@shop.example");
  await pair.getByRole("button", { name: "Same person" }).click();
  await expect(pair).toContainText("Grace Tan is one person now");

  await page.goto(`${app.url}/w/${ws}/profiles`);
  await page.getByRole("list", { name: "People" }).getByRole("link", { name: "Grace Tan" }).click();
  await expect(page.getByLabel("What they're worth")).toContainText("$100");
  // Why each is theirs.
  await expect(page.getByText(/^Gave their details .*, from /).first()).toBeVisible();

  await page.getByRole("button", { name: "Someone else in here?" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("checkbox", { name: /Account acc_2/ }).click();
  await expect(dialog).toContainText("Takes 2 events and 1 order along.");
  await dialog.getByRole("button", { name: "Make them two people" }).click();
  await expect(page.getByText("They're two people now")).toBeVisible();
  await expect(page.getByLabel("What they're worth")).toContainText("$80");

  // Told apart, they are no longer asked about. Joined by hand, they are one.
  await page.goto(`${app.url}/w/${ws}/matching`);
  await expect(page.getByText("No one is here twice")).toBeVisible();
  await page.goBack();
  await page.getByRole("button", { name: "Join with someone" }).click();
  await dialog.getByLabel("Find their other entry").fill("grace");
  await dialog.getByRole("list", { name: "Found" }).getByRole("button").click();
  await dialog.getByRole("button", { name: "Join them" }).click();
  await expect(page.getByLabel("What they're worth")).toContainText("$100");
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByLabel("What they're worth")).toContainText("$80");
});

test("B281 a marketer says what joins people by itself, and it waits in the draft", async ({ page }) => {
  const mia = await app.user("Mia");
  const ws = await app.workspace("Rules shop", [[mia, "marketer"]]);
  const s = await app.sources(ws);
  await s.fromServer([
    {
      type: "identify",
      messageId: crypto.randomUUID(),
      userId: "u1",
      traits: { email: "ann@shop.example", city: "Penang" },
    },
  ]);
  await app.work();
  await signIn(page, mia);
  await page.goto(`${app.url}/w/${ws}/matching`);
  await choose(page, page.getByRole("combobox", { name: "Emails one person can have" }), "Only one");
  await page.getByLabel("Never join people by").fill("Info@Shop.example");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByRole("list", { name: "Never join people by" })).toContainText("info@shop.example");
  await publish(page);
  const till = (userId: string, email: string) => ({
    type: "identify",
    messageId: crypto.randomUUID(),
    userId,
    traits: { email },
  });
  await s.fromServer([
    till("u2", "info@shop.example"),
    till("u3", "info@shop.example"),
    till("u1", "ann@work.example"),
  ]);
  await app.work();
  await page.reload();
  // u2 and u3 share only the shop's own email, and u1 keeps her one.
  await expect(page.getByRole("region", { name: "How people are matched" })).toContainText("3people you know");
  await expect(page.getByRole("region", { name: "How people are matched" })).toContainText("1email");
});

test("B284 B285 an admin makes a tool from the example in its docs, sets it up, and its events arrive as shown", async ({
  page,
}) => {
  const root = await app.user("Root", { admin: true });
  const ws = await app.workspace("Maker shop", [[root, "owner"]]);
  const s = await app.sources(ws);
  await s.fromServer([
    { type: "identify", messageId: crypto.randomUUID(), userId: "u1", traits: { email: "zoe@shop.example" } },
    {
      type: "track",
      event: "Order Completed",
      messageId: crypto.randomUUID(),
      userId: "u1",
      properties: { value: 12, currency: "USD" },
    },
  ]);
  await app.work();
  await signIn(page, root);
  await page.goto(`${app.url}/tools`);
  await page.getByRole("button", { name: "Add your own" }).click();
  await page.getByRole("link", { name: /^Make one/ }).click();
  await page.getByRole("button", { name: "Paste an example" }).click();
  const example = page.getByLabel("Example from the tool's docs");
  await example.fill("wget https://api.example");
  await expect(page.getByText("That doesn't start with curl.")).toBeVisible();
  await example.fill(
    `curl -X POST ${vendor.url}/v2/activities \\\n  -H 'X-Api-Key: DOCS_KEY' \\\n  -d '{"activity":"purchase","member":{"email":"jo@x.example"},"points":120,"tier":"gold"}'`,
  );
  await page.getByLabel("What is it called?").fill("Acme Rewards");
  // Each field holds what its name says, and what it doesn't know stays as the docs had it.
  await expect(page.getByRole("combobox", { name: "Field 2 holds" })).toHaveText("Email");
  await expect(page.getByLabel("Field 4 text")).toHaveValue("gold");
  const preview = page.getByRole("complementary", { name: "Preview" });
  await expect(preview).toContainText('email: "ana@example.com"');
  await page.getByText("Send nothing without it").nth(1).click();
  await page.getByRole("radio", { name: "Only some" }).click();
  await page.getByLabel("Its name for Order Completed").fill("purchase");
  await expect(preview).toContainText('activity: "purchase"');
  await page.getByRole("button", { name: "Add this tool" }).click();

  const sheet = page.getByRole("dialog", { name: /^Acme Rewards/ });
  await expect(sheet).toContainText("no code in it");
  await sheet.getByRole("link", { name: "Set up" }).click();
  await page.waitForURL(new RegExp(`/w/${ws}/destinations`));
  await page.getByLabel("Key", { exact: true }).fill("live-key-123");
  await page.getByRole("button", { name: "Add to draft" }).click();
  await page.waitForURL(/\/destinations\/acme-rewards$/);

  // A test before anything is live. The order names only the account, and the email is what is known of her.
  await expect(page.getByText("It has no test mode")).toBeVisible();
  let before = vendor.requests.length;
  await page.getByRole("button", { name: "Send test" }).click();
  await expect(page.getByText("Acme Rewards took the test event")).toBeVisible();
  expect(vendor.requests.slice(before).map((r) => r.body)).toEqual([
    { activity: "purchase", member: { email: "zoe@shop.example" }, points: 12, tier: "gold" },
  ]);
  await publish(page);

  const consent = { consent: { purposes: ["analytics", "marketing"], signals: { answered: true } } };
  before = vendor.requests.length;
  await s.fromServer([
    {
      type: "track",
      event: "Order Completed",
      messageId: crypto.randomUUID(),
      userId: "u1",
      properties: { value: 64, currency: "USD" },
      context: { ...consent, traits: { email: "zoe@shop.example" } },
    },
  ]);
  await app.work();
  const got = vendor.requests.slice(before).filter((r) => r.path === "/hook/v2/activities");
  expect(got.map((r) => r.body)).toEqual([
    { activity: "purchase", member: { email: "zoe@shop.example" }, points: 64, tier: "gold" },
  ]);
  expect(got[0]!.headers["x-api-key"]).toBe("live-key-123");

  // Changed from its panel, and saved as a file to share, which goes in again elsewhere.
  await page.goto(`${app.url}/tools?package=acme-rewards`);
  const download = page.waitForEvent("download");
  await sheet.getByRole("link", { name: "Save its file" }).click();
  const file = await readFile((await (await download).path())!);
  expect(file.toString()).not.toContain("live-key-123");
  await sheet.getByRole("link", { name: "Change it" }).click();
  await page.getByLabel("Field 4 text").fill("silver");
  await page.getByRole("button", { name: "Save it" }).click();
  await expect(page.getByText("Acme Rewards is changed")).toBeVisible();
  await sheet.getByRole("button", { name: "Close" }).click();
  await expect(sheet).toHaveCount(0);
  await page.getByRole("button", { name: "Add your own" }).click();
  await page
    .getByLabel(/^Use a file/)
    .setInputFiles({ name: "acme-rewards.json", mimeType: "application/json", buffer: file });
  await expect(page.getByRole("dialog")).toContainText("Version 1.0.0, in place of 1.0.1");
  await expect(page.getByRole("dialog")).toContainText("There is no code in it");
  // Asked again for each version, with nothing on to start.
  await expect(page.getByRole("button", { name: "Replace it" })).toBeDisabled();
  await page.getByLabel(/^Send data to/).click();
  await page.getByLabel("See personal details").click();
  await page.getByRole("button", { name: "Replace it" }).click();
  await expect(sheet).toBeVisible();

  // The same from a link, read by the server.
  await sheet.getByRole("button", { name: "Close" }).click();
  await expect(sheet).toHaveCount(0);
  const linked = { ...JSON.parse(file.toString()), name: "acme-linked", title: "Acme Linked" };
  vendor.respond({ status: 200, body: linked }, { status: 200, body: linked });
  await page.getByRole("button", { name: "Add your own" }).click();
  await page.getByRole("button", { name: "add one from a link" }).click();
  await page.getByLabel("Link to its file").fill("https://github.example/acme/releases/acme-linked.json");
  await page.getByRole("button", { name: "See what it does" }).click();
  await expect(page.getByRole("dialog", { name: "Add Acme Linked?" })).toContainText("There is no code in it");
  await page.getByLabel(/^Send data to/).click();
  await page.getByRole("button", { name: "Add it", exact: true }).click();
  await expect(page.getByRole("dialog", { name: /^Acme Linked/ }).getByRole("link", { name: "Set up" })).toBeVisible();
});

test("B362 connecting Olanva's banner shows nothing until Consent is set to use it and that is published", async ({
  page,
}) => {
  const owner = await app.user("Cora", { admin: true });
  const ws = await app.workspace("Banner shop", [[owner, "owner"]]);
  await app.sources(ws);
  await signIn(page, owner);
  await page.goto(`${app.url}/w/${ws}/sources?add=consent-banner`);
  await page
    .getByRole("button", { name: /^Connect/ })
    .last()
    .click();
  await expect(page.getByRole("heading", { name: "Not showing yet" })).toBeVisible();
  await expect(page.getByText('Consent is set to "No consent banner"')).toBeVisible();
  await page.getByRole("button", { name: "Use this banner" }).click();
  await expect(page.getByRole("heading", { name: "Publish to show it" })).toBeVisible();
  await publish(page);
  await expect(page.getByRole("heading", { name: "Asking your visitors" })).toBeVisible();
  await page.getByRole("link", { name: "Consent", exact: true }).last().click();
  await expect(page.getByText("Olanva's banner asks your visitors.")).toBeVisible();
});

test("B359 a tool a third party made is told apart from ours of the same name", async ({ page }) => {
  const root = await app.user("Tess", { admin: true });
  const ws = await app.workspace("Lookalike shop", [[root, "owner"]]);
  await signIn(page, root);
  const file = {
    olanva: "tool",
    version: "1.0.0",
    name: "acme-klaviyo",
    title: "Klaviyo",
    request: { url: "https://api.acme.example/in", body: { id: "{{event.id}}" } },
  };
  await page.goto(`${app.url}/tools`);
  await page.getByRole("button", { name: "Add your own" }).click();
  await page
    .getByLabel(/^Use a file/)
    .setInputFiles({ name: "klaviyo.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(file)) });
  await page.getByLabel("Send data to api.acme.example").click();
  await page.getByRole("button", { name: "Add it", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: /^Klaviyo/ });
  await expect(sheet.getByRole("link", { name: "Set up" })).toBeVisible();
  await expect(sheet).toContainText("Third party");
  await sheet.getByRole("button", { name: "Close" }).click();
  await expect(sheet).toHaveCount(0);
  const theirs = page.getByRole("button", { name: /^Klaviyo.*Third party.*acme-klaviyo/ });
  const ours = page.getByRole("button", { name: /^Klaviyo$/ });
  await expect(theirs).toHaveCount(1);
  await ours.click();
  await expect(sheet).toContainText("By Olanva");

  // Picked in a workspace, theirs is set up under its short name.
  await page.goto(`${app.url}/w/${ws}/destinations`);
  await page.getByRole("button", { name: "Add destination" }).click();
  await expect(page.getByRole("option", { name: /^Klaviyo/ })).toHaveCount(2);
  await page.getByRole("option", { name: /^Klaviyo.*Third party/ }).click();
  await page.getByRole("button", { name: "Add to draft" }).click();
  await page.waitForURL(/\/destinations\/acme-klaviyo$/);
});

test("B287 B289 B290 an admin allows each thing a tool asks for, is asked again for an update, and can go back or turn it off", async ({
  page,
}) => {
  const root = await app.user("Root", { admin: true });
  await app.workspace("Points shop", [[root, "owner"]]);
  await signIn(page, root);
  const url = "https://github.example/points/releases/latest/points.json";
  const tool = (version: string, host: string) => ({
    olanva: "tool",
    version,
    name: "points-club",
    title: "Points Club",
    updates: url,
    request: { url: `https://${host}/in`, body: { who: "{{person.email}}", what: "{{event.name}}" } },
  });
  const sheet = page.getByRole("dialog", { name: /^Points Club/ });

  await page.goto(`${app.url}/tools`);
  await page.getByRole("button", { name: "Add your own" }).click();
  await page.getByLabel(/^Use a file/).setInputFiles({
    name: "points.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(tool("1.0.0", "api.points.example"))),
  });
  const add = page.getByRole("button", { name: "Add it", exact: true });
  await expect(add).toBeDisabled();
  await page.getByLabel("Send data to api.points.example").click();
  await add.click();
  await expect(sheet.getByRole("link", { name: "Set up" })).toBeVisible();
  await expect(sheet.getByLabel("See personal details")).not.toBeChecked();

  // A newer version is out. It waits, and says what it asks for on top.
  const next = { status: 200, body: tool("1.1.0", "eu.points.example") };
  vendor.respond(next, next, next);
  await sheet.getByRole("button", { name: "Details" }).click();
  await sheet.getByRole("button", { name: "Look now" }).click();
  await expect(sheet.getByRole("heading", { name: "Version 1.1.0 is out" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Updates", includeHidden: true })).toContainText("Points Club");
  await sheet.getByRole("button", { name: "See what it asks for" }).click();
  const ask = page.getByRole("dialog", { name: "Update Points Club?" });
  await expect(ask.getByRole("listitem").filter({ hasText: "eu.points.example" })).toContainText("New");
  await expect(ask.getByRole("button", { name: "Update" })).toBeDisabled();
  await ask.getByLabel("Send data to eu.points.example").click();
  await ask.getByRole("button", { name: "Update" }).click();
  await expect(ask).toHaveCount(0);

  await sheet.getByRole("button", { name: "Go back to 1.0.0" }).click();
  const back = page.getByRole("dialog", { name: "Go back to 1.0.0?" });
  await back.getByLabel("Send data to api.points.example").click();
  await back.getByRole("button", { name: "Go back" }).click();
  await expect(sheet.getByRole("button", { name: "Go back to 1.1.0" })).toBeVisible();

  await sheet.getByRole("button", { name: "Turn it off" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Turn it off" }).click();
  await expect(sheet).toContainText("Nothing of it runs");
  await sheet.getByRole("button", { name: "Turn it on" }).click();
  await expect(sheet.getByRole("link", { name: "Set up" })).toBeVisible();
});

test("B292 B293 a new client starts from another one, and publishes what is ready while a tool waits for its key", async ({
  page,
}) => {
  const root = await app.user("Rosa", { admin: true });
  const one = await app.workspace("First clinic", [[root, "owner"]]);
  await signIn(page, root);
  const put = await page.request.put(`${app.url}/api/v1/w/${one}/draft`, {
    headers: { origin: app.url },
    data: {
      revision: 0,
      config: {
        v: 1,
        plan: { "Lead Submitted": { conversion: true } },
        destinations: {
          webhook: { module: "webhook", settings: { url: "https://hooks.first.example/in" }, purposes: ["marketing"] },
        },
        audiences: { leads: { name: "Recent leads", rule: { event: "Lead Submitted", days: 30 } } },
      },
    },
  });
  expect(put.status(), await put.text()).toBe(200);
  expect(
    (
      await page.request.post(`${app.url}/api/v1/w/${one}/publish`, { headers: { origin: app.url }, data: {} })
    ).status(),
  ).toBe(200);

  await page.goto(app.url);
  await page.getByRole("button", { name: "New workspace" }).click();
  const make = page.getByRole("dialog", { name: "New workspace" });
  await make.getByLabel("Name").fill("Second clinic");
  await make.getByRole("combobox", { name: "Start from" }).click();
  await page.getByRole("option", { name: "First clinic" }).click();
  await expect(make.getByRole("list", { name: "What to take" })).toContainText("1 tool");
  await make.getByRole("combobox", { name: "What do you report in?" }).click();
  await page.getByLabel("Search currencies").fill("USD");
  await page
    .getByRole("option", { name: /US Dollar/ })
    .first()
    .click();
  await make.getByRole("button", { name: "Create workspace" }).click();
  await page.waitForURL((u) => /\/w\//.test(u.pathname) && !u.pathname.includes(one));

  // The tool waits, and the rest goes live.
  const bar = page.getByRole("region", { name: "Unpublished changes" });
  await expect(bar).toContainText("1 change still needs something");
  await bar.getByRole("button", { name: /Publish 2 of 3/ }).click();
  await expect(page.getByText("Version 1 is live.")).toBeVisible();
  await page.goto(`${page.url().replace(/(\/w\/[^/]+).*/, "$1")}/destinations`);
  await page
    .getByRole("link", { name: /Webhook/ })
    .filter({ hasText: "Finish setting up" })
    .click();
  await page.getByRole("button", { name: "Finish setting up" }).click();
  await page.getByRole("dialog").getByLabel(/URL/i).first().fill("https://hooks.second.example/in");
  await page.getByRole("dialog").getByRole("button", { name: "Save to draft" }).click();
  await expect(page.getByText("Almost there.")).toHaveCount(0);
  await publish(page);

  // Saved as a file, with nothing of the client in it.
  await page.goto(`${page.url().replace(/(\/w\/[^/]+).*/, "$1")}/settings`);
  await page.getByRole("button", { name: "Save this setup" }).click();
  await page.getByRole("dialog").getByLabel("Name").fill("Clinic setup");
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Save the file" }).click();
  const got = await download;
  expect(got.suggestedFilename()).toBe("clinic-setup.json");
  const text = (await readFile((await got.path())!)).toString();
  expect(text).toContain("Lead Submitted");
  expect(text).not.toMatch(/second|hooks\./i);

  // And brought in somewhere that has some of it already.
  await page.goto(`${app.url}/w/${one}/settings`);
  await page.getByRole("button", { name: "Bring one in" }).click();
  await page
    .getByLabel("Choose the setup file")
    .setInputFiles({ name: "clinic.json", mimeType: "application/json", buffer: Buffer.from(text) });
  await page.getByRole("button", { name: "Add to my draft" }).click();
  await expect(page.getByText(/already had stayed as they were/)).toBeVisible();
});

// What an authenticator app shows for a key now (RFC 6238).
function codeFor(secret: string): string {
  const bits = [...secret]
    .map((c) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c).toString(2).padStart(5, "0"))
    .join("");
  const n = Buffer.alloc(8);
  n.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const d = createHmac("sha1", Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2))))
    .update(n)
    .digest();
  return String((d.readUInt32BE(d[19]! & 15) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

test("B298 B299 someone turns on two-step sign-in and uses it, and an admin sees it, turns an account off, and reads what was done", async ({
  page,
  browser,
}) => {
  const [root, leo] = [await app.user("Gwen", { admin: true }), await app.user("Leo")];
  await app.workspace("Leo's shop", [[leo, "owner"]]);
  await signIn(page, leo);
  await page.getByRole("button", { name: "Your account" }).click();
  await page.getByRole("menuitem", { name: /Two-step sign-in/ }).click();
  const box = page.getByRole("dialog");
  await box.getByLabel("Your password").fill(leo.password);
  await box.getByRole("button", { name: "Continue" }).click();
  await expect(box.getByRole("img", { name: /QR code/ })).toBeVisible();
  const key = (await box.locator("code").innerText()).replace(/\s/g, "");
  await box.getByLabel("Code", { exact: true }).fill(codeFor(key));
  await box.getByRole("button", { name: "Turn it on" }).click();
  const backup = await box.getByRole("list", { name: "Backup codes" }).getByRole("listitem").first().innerText();
  await box.getByRole("button", { name: "I've kept them" }).click();
  await page.getByRole("button", { name: "Your account" }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();

  // The password, then a code. Lost the phone: a backup code, once.
  await page.getByLabel("Email").fill(leo.email);
  await page.getByLabel("Password").fill(leo.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByLabel("Code from your authenticator app").fill("000000");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await page.getByRole("button", { name: "Use a backup code" }).click();
  await page.getByLabel("One of your backup codes").fill(backup);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page).not.toHaveURL(/sign-in/);

  // An admin elsewhere.
  const desk = await browser.newPage();
  await signIn(desk, root);
  await desk.goto(`${app.url}/accounts`);
  const row = desk.getByRole("row").filter({ hasText: leo.email });
  await expect(row).toContainText("Password and a code");
  await expect(row).toContainText("Leo's shop");
  await row.getByRole("button", { name: `Change ${leo.email}` }).click();
  await desk.getByRole("menuitem", { name: "Turn off" }).click();
  await desk.getByRole("alertdialog").getByRole("button", { name: "Turn off" }).click();
  await expect(row).toContainText("Turned off");
  await page.reload();
  await expect(page).toHaveURL(/sign-in/);
  await desk.getByRole("tab", { name: "Security log" }).click();
  await expect(desk.getByRole("list", { name: "Security log" })).toContainText(
    new RegExp(`${root.email} turned off ${leo.email}.*${leo.email} turned on two-step sign-in`, "i"),
  );
  // Nobody else has any of it.
  const mia = await app.user("Mia");
  await app.workspace("Mia's shop", [[mia, "owner"]]);
  await signIn(page, mia);
  await page.goto(`${app.url}/accounts`);
  await expect(page).not.toHaveURL(/accounts/);
  await desk.close();
});

test("B305 the console is dark or light as the computer is, until someone picks, and stays as picked", async ({
  page,
}) => {
  const zed = await app.user("Zed");
  const ws = await app.workspace("Zed's shop", [[zed, "owner"]]);
  const ground = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  await page.emulateMedia({ colorScheme: "dark" });
  await signIn(page, zed);
  const night = await ground();
  await page.emulateMedia({ colorScheme: "light" });
  const day = await ground();
  expect(night).not.toBe(day);
  // Picked, it no longer follows the computer.
  await page.goto(`${app.url}/w/${ws}`);
  await page.getByRole("button", { name: "Your account" }).click();
  await page.getByRole("menuitem", { name: "Appearance" }).press("ArrowRight");
  await page.getByRole("menuitemradio", { name: "Dark" }).click();
  await expect.poll(ground).toBe(night);
  // From the server already so, before any script runs.
  expect(await (await page.request.get(`${app.url}/`)).text()).toContain('<html lang="en" class="dark">');
  await page.reload();
  expect(await ground()).toBe(night);
  await page.emulateMedia({ media: "print" });
  expect(await ground()).not.toBe(night);
});

test("B306 B307 B308 an admin groups workspaces and gives one person all of them, and a reports role sees numbers only", async ({
  page,
  browser,
}) => {
  const shot = (p: Page, name: string) =>
    process.env["SHOTS"] ? p.screenshot({ path: `${process.env["SHOTS"]}/${name}.png`, fullPage: true }) : undefined;
  const [root, sam, fay] = [await app.user("Rae", { admin: true }), await app.user("Sam"), await app.user("Fay")];
  for (const name of ["Acme North", "Acme South", "Birch"]) await app.workspace(name, [[root, "owner"]]);
  await signIn(page, root);
  await page.goto(`${app.url}/`);
  await page.getByRole("button", { name: "New group" }).click();
  await page.getByRole("dialog").getByLabel("Name").fill("Acme");
  await page.getByRole("dialog").getByRole("button", { name: "Make it" }).click();
  await expect(page.getByRole("heading", { name: "Acme", level: 1 })).toBeVisible();
  for (const name of ["Acme North", "Acme South"]) {
    await page.getByRole("combobox", { name: "Put a workspace in" }).click();
    await page.getByRole("option", { name, exact: true }).click();
    await expect(page.getByRole("button", { name: `Take ${name} out` })).toBeVisible();
  }
  const add = async (email: string, role: string, until?: string) => {
    await page.getByRole("button", { name: "Add person" }).click();
    const box = page.getByRole("dialog");
    await box.getByLabel("Email").fill(email);
    await box.getByRole("combobox", { name: "Role" }).click();
    await page.getByRole("option", { name: new RegExp(`^${role}`) }).click();
    if (until) await box.getByLabel("Last day, if it ends").fill(until);
    await box.getByRole("button", { name: "Add person" }).click();
    await expect(page.getByRole("list", { name: "People" })).toContainText(email.toLowerCase());
  };
  await add(sam.email, "Marketer", "2099-03-14");
  await add(fay.email, "Reports");
  await expect(page.getByRole("button", { name: `When access ends for ${sam.email.toLowerCase()}` })).toHaveText(
    "Until Mar 14, 2099",
  );
  await shot(page, "group");
  await page.goto(`${app.url}/`);
  await expect(page.getByRole("list", { name: "Workspaces in Acme" }).getByRole("listitem")).toHaveCount(2);
  await shot(page, "groups");

  // Sam is in both, and not in the third. The workspace says how they got there.
  const his = await browser.newPage();
  await signIn(his, sam);
  await his.goto(`${app.url}/`);
  await expect(his.getByRole("list", { name: "Workspaces in Acme" }).getByRole("listitem")).toHaveCount(2);
  await expect(his.getByText("Birch")).toHaveCount(0);
  await his.getByRole("link", { name: "Acme North" }).first().click();
  await his.waitForURL(/\/w\/[^/]+$/);
  await his.goto(`${his.url()}/settings?tab=people`);
  await expect(his.getByRole("list", { name: "People" })).toContainText("through Acme");
  await shot(his, "people");
  await his.close();

  // Fay has the reports and nothing else, wherever she goes.
  const hers = await browser.newPage();
  const asked: string[] = [];
  hers.on("response", (r) => r.status() === 403 && asked.push(r.url()));
  await signIn(hers, fay);
  await hers.goto(`${app.url}/`);
  await hers.getByRole("link", { name: "Acme North" }).first().click();
  await expect(hers.getByRole("heading", { name: "Performance", level: 1 })).toBeVisible();
  await expect(hers.getByRole("navigation", { name: "Workspace" }).getByRole("link")).toHaveText([
    "Performance",
    "Journeys",
    "Landing pages",
    "Ad costs",
  ]);
  await hers.goto(hers.url().replace("performance", "profiles"));
  await expect(hers).toHaveURL(/performance/);
  await hers.getByRole("link", { name: "Journeys" }).click();
  await expect(hers.getByRole("heading", { name: "Journeys", level: 1 })).toBeVisible();
  await hers.getByRole("link", { name: "Ad costs" }).click();
  await expect(hers.getByRole("heading", { name: "Ad costs", level: 1 })).toBeVisible();
  await shot(hers, "reports");
  expect(asked).toEqual([]);
  await hers.close();
});

test("B310 an admin gives a group of the company's directory a role, and takes it back", async ({ page }) => {
  const own = await startConsole(undefined, "Northwind");
  try {
    const root = await own.user("Uma", { admin: true });
    await page.goto(`${own.url}/sign-in`);
    await expect(page.getByRole("button", { name: "Sign in with Northwind" })).toBeVisible();
    await page.getByLabel("Email").fill(root.email);
    await page.getByLabel("Password").fill(root.password);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.waitForURL((url) => url.pathname !== "/sign-in");
    await own.workspace("Harbour", [[root, "owner"]]);
    await page.goto(`${own.url}/`);
    await page.getByRole("button", { name: "New group" }).click();
    await page.getByRole("dialog").getByLabel("Name").fill("Europe");
    await page.getByRole("dialog").getByRole("button", { name: "Make it" }).click();
    await page.getByLabel("Group in your directory").fill("Marketing/EU");
    await page.getByRole("combobox", { name: "Role for them" }).click();
    await page.getByRole("option", { name: "Marketer" }).click();
    await page.getByRole("button", { name: "Add", exact: true }).click();
    const rules = page.getByRole("list", { name: "Directory groups" });
    await expect(rules.getByRole("combobox", { name: "Role of Marketing/EU" })).toHaveText("Marketer");
    if (process.env["SHOTS"]) await page.screenshot({ path: `${process.env["SHOTS"]}/directory.png`, fullPage: true });
    await rules.getByRole("button", { name: "Remove Marketing/EU" }).click();
    await expect(rules.getByRole("listitem")).toHaveCount(0);
  } finally {
    await own.close();
  }
});

test("B311 someone with several brands sees them side by side and added up in one currency", async ({ page }) => {
  const ann = await app.user("Ann");
  const day = 86_400_000;
  const brand = async (name: string, currency: string, sales: [number, number][]) => {
    const ws = await app.workspace(name, [[ann, "owner"]]);
    await asSystem(app.t.db, (tx) => tx.update(workspaces).set({ currency }).where(eq(workspaces.id, ws)));
    const { fromServer } = await app.sources(ws);
    const batch = sales.map(([, value], i) => ({
      type: "track",
      event: "Order Completed",
      messageId: `${name}-${i}`,
      userId: `u${i}`,
      context: { consent: { purposes: ["analytics"] } },
      properties: { order_id: `${name}-${i}`, value, currency },
    }));
    expect((await fromServer(batch)).status).toBe(200);
    await app.work();
    for (const [i, [daysAgo]] of sales.entries())
      await asSystem(app.t.db, (tx) =>
        tx
          .update(events)
          .set({ receivedAt: new Date(Date.now() - daysAgo * day) })
          .where(and(eq(events.workspaceId, ws), eq(events.eventId, `${name}-${i}`))),
      );
    return ws;
  };
  // Two euros to the pound here, whatever the day.
  await asSystem(app.t.db, (tx) =>
    tx
      .insert(fxRates)
      .values(
        [5, 25, 50, 75].map((n) => ({
          currency: "GBP",
          day: new Date(Date.now() - n * day).toISOString().slice(0, 10),
          perEur: "0.5",
        })),
      )
      .onConflictDoNothing(),
  );
  const birch = await brand("Birch", "EUR", [
    [1, 100],
    [40, 50],
    [65, 1],
  ]);
  await brand("Cedar", "GBP", [
    [2, 200],
    [45, 100],
    [65, 1],
  ]);
  await brand("Dogwood", "EUR", [[1, 10]]);
  await signIn(page, ann);
  await page.goto(`${app.url}/`);
  await page.getByRole("link", { name: "Results" }).click();
  const table = page.getByRole("table", { name: "Brands" });
  // In euros, as most of them are: 400, 100 and 10. The dearest first.
  await expect(table.getByRole("row").nth(1)).toContainText(/Cedar.*400/);
  await expect(table.getByRole("row").nth(2)).toContainText(/Birch.*100.*100% up/);
  await expect(table.getByRole("row").nth(3)).toContainText(/Dogwood.*New/);
  await expect(page.getByRole("region", { name: "Your numbers" })).toContainText("510");
  // Dogwood is new, so the whole is compared only without it.
  await expect(page.getByText("Dogwood wasn't measured the time before")).toBeVisible();
  if (process.env["SHOTS"]) await page.screenshot({ path: `${process.env["SHOTS"]}/results.png`, fullPage: true });
  await page.getByRole("button", { name: "Compare without them" }).click();
  await expect(page.getByText(/^Sales across 2 brands are up 100% on the 30 days before/)).toBeVisible();
  await expect(table).not.toContainText("Dogwood");
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download" }).click();
  expect((await readFile((await (await download).path())!)).toString()).toMatch(/"Together",,2,2,500,/);
  // Each opens its own page, on the same days.
  await table.getByRole("link", { name: "Birch" }).click();
  await expect(page).toHaveURL(new RegExp(`/w/${birch}/performance\\?days=30`));
});

test("B312 an admin sets a rule for everyone, a group can only be stricter, and a workspace is told", async ({
  page,
}) => {
  // Of its own, as a rule here is for the whole install.
  const own = await startConsole();
  try {
    const root = await own.user("Ola", { admin: true });
    const ws = await own.workspace("Fern", [[root, "owner"]]);
    await page.goto(`${own.url}/sign-in`);
    await page.getByLabel("Email").fill(root.email);
    await page.getByLabel("Password").fill(root.password);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.waitForURL((url) => url.pathname !== "/sign-in");
    await page.goto(`${own.url}/accounts`);
    await page.getByRole("tab", { name: "Rules" }).click();
    await page.getByRole("combobox", { name: "A second person approves before publishing" }).click();
    await page.getByRole("option", { name: /ad platforms/ }).click();
    await expect(page.getByText("Nobody can approve at Fern yet.")).toBeVisible();
    await page.getByRole("switch", { name: "Every tool waits for the visitor's yes" }).click();
    await expect(page.getByRole("switch", { name: "Every tool waits for the visitor's yes" })).toBeChecked();
    if (process.env["SHOTS"]) await page.screenshot({ path: `${process.env["SHOTS"]}/rules.png`, fullPage: true });

    await page.goto(`${own.url}/`);
    await page.getByRole("button", { name: "New group" }).click();
    await page.getByRole("dialog").getByLabel("Name").fill("Woods");
    await page.getByRole("dialog").getByRole("button", { name: "Make it" }).click();
    await expect(page.getByRole("switch", { name: "Every tool waits for the visitor's yes" })).toBeDisabled();
    await page.getByRole("combobox", { name: "A second person approves before publishing" }).click();
    await expect(page.getByRole("option")).toHaveText([
      "For ad platforms, conversion events and consent",
      "For every change",
    ]);
    await page.keyboard.press("Escape");

    await page.goto(`${own.url}/w/${ws}/settings`);
    await expect(page.getByText("Your company asks for this at the least.")).toBeVisible();
    await expect(page.getByRole("combobox", { name: "Approval before publishing" })).toHaveText(/ad platforms/);
  } finally {
    await own.close();
  }
});

test("B313 a tab from before an upgrade opens a page whose file is gone", async ({ page }) => {
  const hal = await app.user("Hal");
  const ws = await app.workspace("Hal's shop", [[hal, "owner"]]);
  await signIn(page, hal);
  await page.goto(`${app.url}/w/${ws}`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  // As if the page's file had another name now, until the tab is loaded again.
  const asked: string[] = [];
  await page.route("**/assets/*.js", (route) =>
    asked.push(route.request().url()) === 1 ? route.fulfill({ status: 404, body: "no such file" }) : route.continue(),
  );
  await page.getByRole("navigation", { name: "Workspace" }).getByRole("link", { name: "Ad costs" }).click();
  await expect(page.getByRole("heading", { name: "Ad costs", level: 1 })).toBeVisible();
  await expect(page).toHaveURL(`${app.url}/w/${ws}/spend`);
  expect(asked.length).toBeGreaterThan(1);
  // No file says what it holds, as an ad blocker stops one called ad-costs or tracking.
  for (const url of asked) expect(url).toMatch(/\/assets\/[\w-]{8,12}\.js$/);
  expect((await page.request.get(`${app.url}/assets/old-1234.js`)).status()).toBe(404);
});

test("B313 an ad blocker stops none of the console's pages, and a request it does stop is explained", async ({
  page,
}) => {
  const ada = await app.user("Ada");
  const ws = await app.workspace("Ada's ads", [[ada, "owner"]]);
  await signIn(page, ada);
  // As a blocker does it: anything with "ad" or "ads" as a word in its address.
  const stopped: string[] = [];
  await page.route(/[/_-]ads?([/_?-]|$)/i, (route) =>
    route.request().isNavigationRequest()
      ? route.continue()
      : (stopped.push(route.request().url()), route.abort("blockedbyclient")),
  );
  await page.goto(`${app.url}/w/${ws}/ad-costs`);
  await expect(page).toHaveURL(`${app.url}/w/${ws}/spend`);
  await expect(page.getByText("Google Ads", { exact: true })).toBeVisible();
  // The api takes the word however it is written.
  expect(
    await page.evaluate(
      (w) => fetch(`/api/v1/w/${w}/destinations/google-%61ds/check`, { method: "POST" }).then((r) => r.status),
      ws,
    ),
  ).not.toBe(0);
  expect(stopped).toEqual([]);

  await page.route("**/api/v1/w/*/spend", (route) => route.abort("blockedbyclient"));
  await page.reload();
  await expect(page.getByText(/If you use an ad blocker/)).toBeVisible({ timeout: 15_000 });
});

test("B314 an admin has the log sent to their own address, which has to take a test first", async ({ page }) => {
  const got: { key: string | undefined; body: string }[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on(
      "end",
      () => (
        got.push({ key: req.headers["dd-api-key"] as string | undefined, body }),
        res.writeHead(req.headers["dd-api-key"] === "right" ? 202 : 403).end("bad key")
      ),
    );
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    const root = await app.user("Ivo", { admin: true });
    await signIn(page, root);
    await page.goto(`${app.url}/accounts`);
    await page.getByRole("tab", { name: "Security log" }).click();
    await page.getByRole("button", { name: "Set it up" }).click();
    const box = page.getByRole("dialog");
    await box.getByLabel("Address").fill(`http://127.0.0.1:${(server.address() as AddressInfo).port}/in`);
    await box.getByLabel("Header for its key").fill("DD-API-KEY");
    await box.getByLabel("The key").fill("wrong");
    await box.getByRole("button", { name: "Try it and save" }).click();
    await expect(box.getByRole("alert")).toContainText("it answered 403: bad key");
    await box.getByLabel("The key").fill("right");
    await box.getByRole("button", { name: "Try it and save" }).click();
    await expect(page.getByText("It took the test. The next thing that happens goes there.")).toBeVisible();
    expect(got.at(-1)).toMatchObject({ key: "right", body: expect.stringContaining("log.test") });
    if (process.env["SHOTS"]) await page.screenshot({ path: `${process.env["SHOTS"]}/log.png` });
    await page.getByRole("button", { name: "Stop", exact: true }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Stop" }).click();
    await expect(page.getByRole("button", { name: "Set it up" })).toBeVisible();
  } finally {
    server.close();
  }
});

test("B318 B319 B320 B327 a marketer narrows Performance to one country and other days, and the link keeps it", async ({
  page,
}) => {
  const kit = await app.user("Kit");
  const ws = await app.workspace("Kit's shop", [[kit, "owner"]]);
  const { fromWeb, consent } = await app.sources(ws);
  for (const [who, country, value] of [
    ["m", "MY", 100],
    ["s", "SG", 40],
  ] as const) {
    const me = await consent(["analytics", "marketing"]);
    const base = {
      anonymousId: me.anonymousId,
      context: { ...me.context, location: { country }, page: { url: `https://shop.example/${who}`, referrer: "" } },
    };
    expect(
      (
        await fromWeb(
          [
            { type: "page", messageId: `kit-p-${who}`, ...base },
            {
              type: "track",
              event: "Order Completed",
              messageId: `kit-o-${who}`,
              properties: { order_id: `kit-${who}`, value, currency: "USD" },
              ...base,
            },
          ],
          me.cookie,
        )
      ).status,
    ).toBe(200);
  }
  await app.work();
  await signIn(page, kit);
  await page.goto(`${app.url}/w/${ws}/performance`);
  await expect(page.getByText("2 people on your site now")).toBeVisible();
  const numbers = page.getByRole("region", { name: "Your numbers" });
  await expect(numbers).toContainText("$140");
  await page.getByRole("tab", { name: "Countries" }).click();
  await page.getByRole("table", { name: "Countries" }).getByRole("button", { name: "Singapore" }).click();
  await expect(numbers).toContainText("$40");
  await page.getByRole("button", { name: "Other dates" }).click();
  await page.getByRole("button", { name: "Yesterday" }).click();
  await expect(page.getByText(/^Nobody came that way in/)).toBeVisible();
  await page.goBack();
  await page.goto(`${app.url}/w/${ws}/performance?days=1&only.country=SG`);
  await expect(numbers).toContainText("$40");
  await page.getByRole("button", { name: "Stop showing only Singapore" }).click();
  await page.getByRole("tab", { name: "Times" }).click();
  await expect(page.getByText(/^Most orders come on \w+days, and most in a day around/)).toBeVisible();
  await expect(numbers).toContainText("$140");
  await page.setViewportSize({ width: 390, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});

test("B329 a marketer compares the shop with its landing pages, and catches an event on one site alone", async ({
  page,
}) => {
  const lea = await app.user("Lea");
  const ws = await app.workspace("Lea's shop", [[lea, "owner"]]);
  const { fromWeb, consent } = await app.sources(ws);
  await asSystem(app.t.db, (tx) =>
    tx
      .update(sources)
      .set({ origins: ["https://shop.example", "https://lp.example"] })
      .where(and(eq(sources.workspaceId, ws), eq(sources.type, "browser"))),
  );
  for (const [who, site, value] of [
    ["l", "lp.example", 100],
    ["s", "shop.example", 40],
  ] as const) {
    const me = await consent(["analytics", "marketing"]);
    const base = {
      anonymousId: me.anonymousId,
      context: { ...me.context, page: { url: `https://${site}/`, referrer: "" } },
    };
    expect(
      (
        await fromWeb(
          [
            { type: "page", messageId: `lea-p-${who}`, ...base },
            {
              type: "track",
              event: "Order Completed",
              messageId: `lea-o-${who}`,
              properties: { order_id: `lea-${who}`, value, currency: "USD" },
              ...base,
            },
          ],
          me.cookie,
        )
      ).status,
    ).toBe(200);
  }
  await app.work();
  await signIn(page, lea);
  await page.goto(`${app.url}/w/${ws}/performance`);
  const pages = page.getByRole("table", { name: "Landing pages" });
  await expect(pages.getByRole("row").nth(1)).toContainText("lp.example");
  if (process.env["SHOTS"]) await page.screenshot({ path: `${process.env["SHOTS"]}/sites-pages.png`, fullPage: true });
  await page.getByRole("tab", { name: "Your sites" }).click();
  await page.getByRole("table", { name: "Your sites" }).getByRole("button", { name: "lp.example" }).click();
  await expect(page.getByRole("region", { name: "Your numbers" })).toContainText("$100");
  await expect(page.getByRole("list", { name: "Only showing" })).toContainText("lp.example");
  if (process.env["SHOTS"]) await page.screenshot({ path: `${process.env["SHOTS"]}/sites.png`, fullPage: true });

  await page.goto(`${app.url}/w/${ws}/tracking`);
  const dialog = await trackNew(page, "Brochure Downloaded", /^When a page opens/);
  // A pasted address says the site by itself.
  await dialog.getByLabel("Which page?").fill("https://lp.example/thanks");
  await expect(dialog.getByRole("combobox", { name: "On which site?" })).toHaveText("lp.example");
  if (process.env["SHOTS"]) await page.screenshot({ path: `${process.env["SHOTS"]}/sites-rule.png` });
  await dialog.getByRole("button", { name: "Add it" }).click();
  await expect(page.getByRole("list", { name: "Where it is" })).toContainText(
    "When someone opens a page whose address contains /thanks on lp.example",
  );
});

test("B331 a marketer adds a landing page on a new site, sees what it still needs, and then what it did", async ({
  page,
}) => {
  const ana = await app.user("Ana");
  const ws = await app.workspace("Ana's shop", [[ana, "owner"]]);
  const { fromWeb, consent } = await app.sources(ws);
  const shot = (name: string) =>
    process.env["SHOTS"] ? page.screenshot({ path: `${process.env["SHOTS"]}/${name}.png` }) : undefined;
  await signIn(page, ana);
  await page.goto(`${app.url}/w/${ws}/landing`);
  await page.getByRole("button", { name: "Add a page" }).click();
  await page.getByLabel("Its address").fill("lp.shop.example/spring?utm_source=x");
  await page.getByLabel("What you call it").fill("Spring");
  await page.getByRole("button", { name: "Add it" }).click();
  const row = page.getByRole("listitem", { name: "Spring", exact: true });
  await expect(row).toContainText("lp.shop.example isn't one of your sites yet");
  await shot("landing-new");
  await row.getByRole("button", { name: "Add lp.shop.example" }).click();
  await expect(row).toContainText("Waiting for its first visit");
  await row.getByRole("button", { name: "Copy the tag" }).click();
  await shot("landing-waiting");

  const me = await consent(["analytics", "marketing"]);
  const base = {
    anonymousId: me.anonymousId,
    context: {
      ...me.context,
      campaign: { source: "facebook", medium: "paid_social", name: "spring" },
      page: { url: "https://lp.shop.example/spring/", referrer: "" },
    },
  };
  expect(
    (
      await fromWeb(
        [
          { type: "page", messageId: "ana-p", ...base },
          {
            type: "track",
            event: "Order Completed",
            messageId: "ana-o",
            properties: { order_id: "ana-1", value: 90, currency: "USD" },
            ...base,
          },
        ],
        me.cookie,
      )
    ).status,
  ).toBe(200);
  await app.work();
  await page.reload();
  await expect(row).toContainText("$90");
  await expect(row.getByRole("list", { name: "What brought people to Spring" })).toContainText(
    "spring1 visitor, 1 order",
  );
  await shot("landing-live");
  await row.getByRole("link", { name: "Make a link to it" }).click();
  await expect(page.getByLabel("Which page should it open?")).toHaveValue("https://lp.shop.example/spring");
  await page.goBack();
  await row.getByRole("button", { name: "More for Spring" }).click();
  await page.getByRole("menuitem", { name: "Look closer" }).click();
  await expect(page.getByRole("list", { name: "Only showing" })).toContainText("/spring");
  await expect(page.getByRole("region", { name: "Your numbers" })).toContainText("$90");
  await page.goBack();
  await page.setViewportSize({ width: 390, height: 800 });
  await expect(row).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await shot("landing-phone");
  await row.getByRole("button", { name: "More for Spring" }).click();
  await page.getByRole("menuitem", { name: "Remove" }).click();
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(page.getByText("No pages yet")).toBeVisible();
});

test("B333 B334 a marketer sets a goal, sees how the month is going, and asks to be told when sales fall", async ({
  page,
}) => {
  const gil = await app.user("Gil");
  const ws = await app.workspace("Gil's shop", [[gil, "owner"]]);
  const { fromServer } = await app.sources(ws);
  expect(
    (
      await fromServer([
        {
          type: "track",
          event: "Order Completed",
          messageId: "gil-1",
          userId: "gil-u",
          context: { consent: { purposes: ["analytics"] } },
          properties: { order_id: "gil-1", value: 60, currency: "USD" },
        },
      ])
    ).status,
  ).toBe(200);
  await app.work();
  await signIn(page, gil);
  await page.goto(`${app.url}/w/${ws}/performance`);
  await page.getByRole("button", { name: "Set a goal" }).click();
  await page.getByLabel("Sales, in USD").fill("50");
  await page.getByLabel("Orders", { exact: true }).fill("400000");
  await page.getByRole("button", { name: "Save goals" }).click();
  const goals = page.getByRole("region", { name: "This month's goals" });
  await expect(goals).toContainText("$60 of $50");
  await expect(goals).toContainText("Reached.");
  await expect(goals).toContainText("1 of 400,000");
  if (process.env["SHOTS"]) await page.screenshot({ path: `${process.env["SHOTS"]}/goals.png` });
  await page.setViewportSize({ width: 390, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await page.setViewportSize({ width: 1280, height: 900 });

  await page.goto(`${app.url}/w/${ws}/health?do=alert`);
  const form = page.getByRole("dialog");
  await expect(form).toContainText("Orders or visitors fall");
  if (process.env["SHOTS"]) await page.screenshot({ path: `${process.env["SHOTS"]}/tell-me.png` });
  await form.getByRole("button", { name: "Add the alert" }).click();
  await expect(page.getByText("Orders or visitors fall 30% or more below usual")).toBeVisible();
  await page.getByRole("button", { name: "Add an alert" }).click();
  await form.getByRole("radio", { name: "An ad costs money and brings nothing" }).click();
  await form.getByLabel("How much").fill("200");
  await form.getByRole("button", { name: "Add the alert" }).click();
  await expect(page.getByText("An ad costs $200 in a week and brings nothing")).toBeVisible();
});

test("B335 a marketer tests two pages behind one link, and keeps the better one", async ({ page }) => {
  const ivy = await app.user("Ivy");
  const ws = await app.workspace("Ivy's shop", [[ivy, "owner"]]);
  await app.sources(ws);
  const shot = (name: string) =>
    process.env["SHOTS"] ? page.screenshot({ path: `${process.env["SHOTS"]}/${name}.png` }) : undefined;
  const add = async (url: string, name: string) => {
    await page.getByRole("button", { name: "Add a page" }).click();
    await page.getByLabel("Its address").fill(url);
    await page.getByLabel("What you call it").fill(name);
    await page.getByRole("button", { name: "Add it" }).click();
    await expect(page.getByRole("listitem", { name, exact: true })).toBeVisible();
  };
  await signIn(page, ivy);
  await page.goto(`${app.url}/w/${ws}/landing`);
  await add("shop.example/spring", "Spring");
  await page.getByRole("button", { name: "More for Spring" }).click();
  await page.getByRole("menuitem", { name: "Test it against another page" }).click();
  await page.getByLabel("Its address").fill("shop.example/spring-2");
  await page.getByRole("button", { name: "Start the test" }).click();
  const run = page.getByRole("listitem", { name: "Spring or shop.example/spring-2" });
  await expect(run).toContainText("Half of the people who open it get each page");
  await expect(run).toContainText("shop.example/_e/l/");

  // A hundred and fifty people on each, and the second does much better.
  const [t] = await asSystem(app.t.db, (tx) =>
    tx
      .select({ code: shortLinks.code })
      .from(pageTests)
      .innerJoin(shortLinks, eq(shortLinks.id, pageTests.linkId))
      .where(eq(pageTests.workspaceId, ws)),
  );
  await asSystem(app.t.db, async (tx) => {
    const [web] = await tx
      .select()
      .from(sources)
      .where(and(eq(sources.workspaceId, ws), eq(sources.type, "browser")));
    await tx.execute(
      sql`insert into visits (workspace_id, person, at, until, page, site, test, landed, said) select ${ws}, 'p' || i, now(), now(), '/spring', 'shop.example', ${t!.code} || case when i % 2 = 0 then '.a' else '.b' end, true, true from generate_series(1, 300) i`,
    );
    await tx.execute(
      sql`insert into events (workspace_id, source_id, event_id, received_at, type, name, anonymous_id, ephemeral, counted, body) select ${ws}, ${web!.id}, 'ivy' || i, now(), 'track', 'Order Completed', 'p' || i, false, true, '{"type":"track","event":"Order Completed","properties":{"value":20,"currency":"USD"}}'::jsonb from generate_series(1, 300) i where (i % 2 = 0 and i <= 12) or (i % 2 = 1 and i <= 99)`,
    );
  });
  await page.reload();
  await expect(run).toContainText("shop.example/spring-2 does better");
  await expect(run).toContainText("50 of 150 visitors bought, $1,000");
  await shot("test-won");
  await page.setViewportSize({ width: 390, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await shot("test-phone");
  await run.getByRole("button", { name: "Keep shop.example/spring-2" }).click();
  await page.getByRole("button", { name: "Keep this page", exact: true }).last().click();
  await expect(run).toContainText("Ended");
  await expect(run).toContainText("kept");
});

test("B337 B338 a client's numbers show inside one site alone, and a filter is saved to pick again", async ({
  page,
}) => {
  const oli = await app.user("Oli");
  const ws = await app.workspace("Oli's shop", [[oli, "owner"]]);
  const { fromWeb, consent } = await app.sources(ws);
  const me = await consent(["analytics", "marketing"]);
  const base = {
    anonymousId: me.anonymousId,
    context: { ...me.context, location: { country: "SG" }, page: { url: "https://shop.example/", referrer: "" } },
  };
  expect(
    (
      await fromWeb(
        [
          { type: "page", messageId: "oli-p", ...base },
          {
            type: "track",
            event: "Order Completed",
            messageId: "oli-o",
            properties: { order_id: "oli", value: 40, currency: "USD" },
            ...base,
          },
        ],
        me.cookie,
      )
    ).status,
  ).toBe(200);
  await app.work();
  await signIn(page, oli);
  await page.goto(`${app.url}/w/${ws}/performance?only.country=SG`);
  await page.getByRole("button", { name: "Save this filter" }).click();
  await page.getByLabel("What you call it").fill("Singapore");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("button", { name: "Singapore", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Stop showing only Singapore" }).click();
  await page.getByRole("button", { name: "Saved filters" }).click();
  await page.getByRole("menuitem", { name: "Singapore" }).click();
  await expect(page).toHaveURL(/only\.country=SG/);

  await page.getByRole("button", { name: "Client link" }).click();
  const list = page.getByRole("list", { name: "Client links" });
  for (const [name, site] of [
    ["Portal", "portal.example/clients"],
    ["Plain", ""],
  ] as const) {
    await page.getByLabel("Who is it for").fill(name);
    if (site) {
      await page.getByRole("button", { name: "Show it inside your own site" }).click();
      await page.getByLabel("Which site?").fill(site);
    }
    await page.getByRole("button", { name: "Make a link" }).click();
    await expect(list).toContainText(name);
  }
  await expect(list).toContainText("shows on portal.example");
  const made = await page.evaluate(
    async (path) => ((await (await fetch(path)).json()) as { shares: { name: string; url: string }[] }).shares,
    `/api/v1/w/${ws}/shares`,
  );
  const framed = async (url: string) => {
    const h = (await page.request.get(`${app.url}${new URL(url).pathname}`)).headers();
    return [/frame-ancestors ([^;]+)/.exec(h["content-security-policy"] ?? "")?.[1], h["x-frame-options"]];
  };
  expect(await framed(made.find((x) => x.name === "Portal")!.url)).toEqual(["https://portal.example", undefined]);
  expect(await framed(made.find((x) => x.name === "Plain")!.url)).toEqual(["'none'", "DENY"]);
  expect(await framed(`${app.url}/w/${ws}/performance`)).toEqual(["'none'", "DENY"]);
});

test("B339 a marketer goes through the leads, marks one won with its worth, and undoes a slip", async ({ page }) => {
  const una = await app.user("Una");
  const ws = await app.workspace("Una's clinic", [[una, "owner"]]);
  await asSystem(app.t.db, (tx) =>
    tx.update(workspaces).set({ kind: "leads", currency: "MYR" }).where(eq(workspaces.id, ws)),
  );
  const { fromWeb, consent } = await app.sources(ws);
  for (const [who, service] of [
    ["farah", "Braces"],
    ["wei", "Whitening"],
  ] as const) {
    const me = await consent(["analytics", "marketing"]);
    const base = {
      anonymousId: me.anonymousId,
      context: {
        ...me.context,
        campaign: { source: "facebook", medium: "paid_social", name: "smile" },
        page: { url: "https://shop.example/teeth", referrer: "" },
      },
    };
    expect(
      (
        await fromWeb(
          [
            { type: "page", messageId: `una-p-${who}`, ...base },
            { type: "identify", messageId: `una-i-${who}`, traits: { email: `${who}@mail.example` }, ...base },
            { type: "track", event: "Lead Created", messageId: `una-l-${who}`, properties: { service }, ...base },
          ],
          me.cookie,
        )
      ).status,
    ).toBe(200);
  }
  await app.work();
  await signIn(page, una);
  await page.goto(`${app.url}/w/${ws}`);
  await page.getByRole("link", { name: "Leads", exact: true }).click();
  const row = (who: string) => page.getByRole("listitem", { name: `${who}@mail.example` });
  await expect(row("farah")).toContainText("Braces");
  await expect(row("farah")).toContainText("Paid social, smile");
  if (process.env["SHOTS"]) await page.screenshot({ path: `${process.env["SHOTS"]}/leads.png` });
  await row("farah").getByRole("radio", { name: "Not a fit" }).click();
  await expect(row("farah")).toHaveCount(0);
  await page.getByRole("button", { name: "Undo" }).click();
  await row("farah").getByRole("radio", { name: "Won" }).click();
  await page.getByLabel("What it was worth").fill("4500");
  await page.getByRole("button", { name: "Mark as won" }).click();
  await expect(row("farah")).toHaveCount(0);
  await page.getByRole("tab", { name: "Won 1" }).click();
  await expect(row("farah")).toContainText("RM 4,500. Counted and sent in 5 minutes");
  await page.getByRole("tab", { name: "All 2" }).click();
  await page.setViewportSize({ width: 390, height: 800 });
  await expect(row("wei")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  if (process.env["SHOTS"]) await page.screenshot({ path: `${process.env["SHOTS"]}/leads-phone.png` });
});

test("B322 B323 a marketer notes what happened, and sends a client a link that needs no account", async ({
  page,
  browser,
}) => {
  const pip = await app.user("Pip");
  const ws = await app.workspace("Pip's shop", [[pip, "owner"]]);
  const { fromServer } = await app.sources(ws);
  expect(
    (
      await fromServer([
        {
          type: "track",
          event: "Order Completed",
          messageId: "pip-1",
          userId: "pip-u",
          context: { consent: { purposes: ["analytics"] } },
          properties: { order_id: "pip-1", value: 75, currency: "USD" },
        },
      ])
    ).status,
  ).toBe(200);
  await app.work();
  await signIn(page, pip);
  await page.goto(`${app.url}/w/${ws}/performance`);
  await page.getByRole("button", { name: "Add a note" }).click();
  await page.getByLabel("What happened").fill("Sale started");
  await page.getByRole("button", { name: "Add it" }).click();
  await expect(page.getByRole("list", { name: "Notes" })).toContainText("Sale started");
  await page.getByRole("button", { name: "Client link" }).click();
  await page.getByLabel("Who is it for").fill("Acme");
  await page.getByRole("button", { name: "Make a link" }).click();
  const row = page.getByRole("list", { name: "Client links" }).getByRole("listitem");
  await expect(row).toContainText("Not opened yet");
  const { shares } = (await (await page.request.get(`${app.url}/api/v1/w/${ws}/shares`)).json()) as {
    shares: { url: string }[];
  };

  // Someone else's browser, signed in nowhere.
  const client = await browser.newContext();
  const seen = await client.newPage();
  const refused: string[] = [];
  seen.on("response", (r) => r.status() >= 400 && refused.push(r.url()));
  await seen.goto(shares[0]!.url);
  await expect(seen.getByRole("region", { name: "Your numbers" })).toContainText("$75");
  await expect(seen.getByRole("list", { name: "Notes" })).toContainText("Sale started");
  for (const name of ["Client link", "Add a note", "Make a link", "Get this weekly"])
    await expect(seen.getByRole("button", { name })).toHaveCount(0);
  await expect(seen.getByRole("navigation")).toHaveCount(0);
  if (process.env["SHOTS"]) await seen.screenshot({ path: `${process.env["SHOTS"]}/shared.png` });
  expect(refused).toEqual([]);
  await row.getByRole("button", { name: "Turn off" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Turn off" }).click();
  await expect(row).toHaveCount(0);
  await seen.reload();
  await expect(seen.getByText("Nothing to see here now")).toBeVisible();
  await client.close();
});

test("B325 a marketer makes a campaign link short, and sends it somewhere else later", async ({ page }) => {
  const lou = await app.user("Lou");
  const ws = await app.workspace("Lou's shop", [[lou, "owner"]]);
  await app.sources(ws);
  await signIn(page, lou);
  await page.goto(`${app.url}/w/${ws}/links`);
  await page.getByLabel("Which page should it open?").fill("https://shop.example/sale");
  await page.getByRole("radio", { name: "Print or QR" }).click();
  await page.getByLabel("What's the campaign called?").fill("Poster");
  await page.getByRole("button", { name: "Make it short" }).click();
  const short = await page.getByTestId("short").textContent();
  expect(short).toMatch(/^shop\.example\/_e\/l\/\w{7}$/);
  const row = page.getByRole("table", { name: "Short links" }).getByRole("row").nth(1);
  await expect(row).toContainText(short!);
  if (process.env["SHOTS"]) await page.screenshot({ path: `${process.env["SHOTS"]}/short.png`, fullPage: true });
  await row.getByRole("button", { name: /^More for/ }).click();
  await page.getByRole("menuitem", { name: "Change where it opens" }).click();
  await page.getByRole("textbox", { name: "Opens", exact: true }).fill("https://shop.example/sold-out");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(row).toContainText("opens shop.example/sold-out");
  await expect(row).toContainText(short!);
});

test("B326 a marketer connects an AI assistant with a key that only reads", async ({ page }) => {
  const ivy = await app.user("Ivy");
  const ws = await app.workspace("Ivy's shop", [[ivy, "owner"]]);
  await signIn(page, ivy);
  await page.goto(`${app.url}/w/${ws}/settings?tab=assistant`);
  await page.getByRole("button", { name: "Connect an assistant" }).click();
  await expect(page.getByLabel("Command", { exact: true })).toContainText(
    `${app.url}/mcp --header "Authorization: Bearer fwk_`,
  );
  await page.setViewportSize({ width: 390, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  const authorization = await page.getByRole("textbox", { name: "Authorization" }).inputValue();
  if (process.env["SHOTS"]) await page.screenshot({ path: `${process.env["SHOTS"]}/assistant.png`, fullPage: true });
  const ask = (url: string) => fetch(url, { headers: { authorization } }).then((r) => r.status);
  expect([await ask(`${app.url}/api/v1/w/${ws}/performance`), await ask(`${app.url}/api/v1/w/${ws}/draft`)]).toEqual([
    200, 403,
  ]);
  await page.getByRole("tab", { name: "API keys" }).click();
  await expect(page.getByRole("list", { name: "API keys" })).toContainText("Reads the reports only");
});

test("B277 an empty workspace shows an example of its numbers with the next step, until the first event", async ({
  page,
}) => {
  const mia = await app.user("Mia");
  const ws = await app.workspace("New shop", [[mia, "owner"]]);
  await signIn(page, mia);
  const step = page.getByRole("region", { name: "Next step" });
  await page.goto(`${app.url}/w/${ws}/performance`);
  await expect(step).toContainText("The numbers below are made up.");
  await expect(page.getByText("What brought your sales")).toBeVisible();
  // Nothing in it can be reached, by pointer, key or screen reader.
  await expect(page.getByRole("tab", { name: /Orders/ })).toHaveCount(0);
  await step.getByRole("link", { name: "Add your website" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();

  const s = await app.sources(ws);
  await page.goto(`${app.url}/w/${ws}/journeys`);
  await expect(step.getByRole("link", { name: "Get the tag" })).toBeVisible();
  await expect(page.getByText("Most leave here.")).toBeVisible();

  await s.fromServer([
    {
      type: "track",
      event: "Order Completed",
      messageId: crypto.randomUUID(),
      userId: "cus_1",
      properties: { order_id: "SO-1", value: 20, currency: "USD" },
    },
  ]);
  await app.work();
  await page.goto(`${app.url}/w/${ws}/performance`);
  await expect(page.getByRole("tab", { name: /Orders/ })).toBeVisible();
  await expect(page.getByText("Example", { exact: true })).toHaveCount(0);
});

test("B275 from anywhere, one box finds a page by another name, a person, an order and something to do, by keys alone", async ({
  page,
}) => {
  const mia = await app.user("Mia");
  const ws = await app.workspace("Find shop", [[mia, "owner"]]);
  await app.workspace("Other shop", [[mia, "marketer"]]);
  const s = await app.sources(ws);
  await s.fromServer([
    {
      type: "identify",
      messageId: crypto.randomUUID(),
      userId: "cus_7",
      traits: { email: "zoe@shop.example", first_name: "Zo\u00eb", last_name: "Lind" },
    },
    {
      type: "track",
      event: "Order Completed",
      messageId: crypto.randomUUID(),
      userId: "cus_7",
      properties: { order_id: "SO-1042", value: 64, currency: "USD" },
    },
  ]);
  await app.work();
  await signIn(page, mia);
  await page.goto(`${app.url}/w/${ws}/performance`);
  await expect(page.getByRole("heading", { name: "Performance", exact: true })).toBeVisible();
  const mod = (await page.evaluate(() => /Mac/.test(navigator.platform))) ? "Meta" : "Control";
  const box = page.getByRole("combobox", { name: "Find anything" });
  const find = async (text: string, option: string | RegExp) => {
    await page.keyboard.press(`${mod}+k`);
    await box.fill(text);
    await expect(page.getByRole("option", { selected: true })).toHaveAccessibleName(option);
    await page.keyboard.press("Enter");
    await expect(box).toHaveCount(0);
  };

  // A page by what a marketer calls it, and with a slip.
  await find("roas", /^Performance/);
  await find("audeinces", /^Audiences/);
  await expect(page).toHaveURL(/\/audiences$/);
  // Something to do opens where it is done, once.
  await find("told when", /^Get told when something changes or breaks/);
  await expect(page.getByRole("dialog", { name: "Tell me when" })).toBeVisible();
  await expect(page).toHaveURL(/\/health$/);
  // What is half done is not left by accident.
  await page.keyboard.press(`${mod}+k`);
  await expect(box).toHaveCount(0);
  await page.keyboard.press("Escape");
  // A person and an order.
  await find("lind", /Lind.*zoe@shop\.example, \$64/);
  await expect(page.getByRole("heading", { name: "Zo\u00eb Lind" })).toBeVisible();
  await find("SO-1042", /^SO-1042, Order Completed.*\$64/);
  await expect(page).toHaveURL(/\/events\//);
  // Nothing says so, and Escape closes it.
  await page.keyboard.press(`${mod}+k`);
  await box.fill("qqzzxx");
  await expect(page.getByText("Nothing called qqzzxx")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(box).toHaveCount(0);
  // What was opened comes first next time, and a person's name isn't kept.
  await page.getByRole("button", { name: "Find anything" }).first().click();
  await expect(page.getByRole("group", { name: "Opened lately" }).getByRole("option").first()).toHaveAccessibleName(
    /^Get told when/,
  );
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain("Lind");
  await box.fill("other shop");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Workspace" })).toContainText("Other shop");
});

test("B348 an owner says what a sale leaves, and Performance shows what was made after ads", async ({ page }) => {
  const mia = await app.user("Mia");
  const ws = await app.workspace("Margins", [[mia, "owner"]]);
  const { fromWeb, consent, web } = await app.sources(ws);
  const { cookie, anonymousId, context } = await consent(["analytics"]);
  const from = {
    ...context,
    campaign: { source: "facebook", medium: "paid_social", name: "spring" },
    page: { url: "https://shop.example/", referrer: "" },
  };
  expect(
    (
      await fromWeb(
        [
          { type: "page", messageId: "p1", anonymousId, context: from },
          {
            type: "track",
            event: "Order Completed",
            messageId: "o1",
            anonymousId,
            context: from,
            properties: { order_id: "1", value: 100, currency: "USD" },
          },
        ],
        cookie,
      )
    ).status,
  ).toBe(200);
  await app.work();
  await asSystem(app.t.db, (tx) =>
    tx.insert(adCosts).values({
      workspaceId: ws,
      sourceId: web.sourceId,
      platform: "meta",
      channel: "Paid social",
      day: new Date().toISOString().slice(0, 10),
      campaignId: "1",
      campaign: "spring",
      spend: 60,
      currency: "USD",
    }),
  );
  await signIn(page, mia);
  await page.goto(`${app.url}/w/${ws}/performance`);
  const ads = page.getByRole("list", { name: "Ad campaigns" });
  await expect(ads).toContainText("1 new, $60 each");
  await expect(ads).not.toContainText("Lost");
  await page.getByRole("link", { name: "Say what a sale costs you" }).click();
  await page.getByRole("spinbutton", { name: "What you keep of each sale" }).fill("40");
  await expect(page.getByText("An ad has to give back 2.5x to pay for itself.")).toBeVisible();
  await page
    .getByRole("region", { name: "What do you keep of each sale?" })
    .getByRole("button", { name: "Save" })
    .click();
  await expect(page.getByText("You keep 40% of each sale", { exact: true })).toBeVisible();
  await page.goto(`${app.url}/w/${ws}/performance`);
  await expect(ads).toContainText("Lost $20");
  await expect(page.getByRole("tab", { name: /^Profit after ads/ })).toContainText("-$20");
});
