import { freshWarehouseDatabase } from "@olanva/testkit";
import { expect, test } from "@playwright/test";
import {
  addWebhook,
  app,
  choose,
  pickEvent,
  publish,
  putDraft,
  signIn,
  useConsole,
  vendor,
} from "../../fixtures/steps.js";

useConsole();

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

test("B402 a page claims nothing before it is read, and says when a part of it couldn't load", async ({ page }) => {
  const mia = await app.user("Mia");
  const ws = await app.workspace("Slow shop", [[mia, "owner"]]);
  await signIn(page, mia);
  await addWebhook(page, ws, "orders", vendor.url);
  await publish(page);

  // Slow, then broken, then well again.
  let answer: () => void = () => {};
  let broken = true;
  const waited = new Promise<void>((r) => (answer = r));
  await page.route(/\/(health|attention)(\?|$)/, async (route) => {
    await waited;
    await (broken ? route.fulfill({ status: 500, json: { error: { message: "no" } } }) : route.continue());
  });
  await page.goto(`${app.url}/w/${ws}/destinations`);
  const row = page.getByRole("list", { name: "Destinations" }).getByRole("listitem");
  await expect(row).toContainText("Webhook");
  await expect(row).not.toContainText("None sent");
  answer();
  await expect(row).toContainText("Couldn't be counted just now", { timeout: 15_000 });
  await expect(page.getByText("Part of this page couldn't load")).toBeHidden();

  // A part that has no words of its own for it is said once for the page.
  await page.goto(`${app.url}/w/${ws}`);
  const said = page.getByText("Part of this page couldn't load");
  await expect(said).toBeVisible({ timeout: 15_000 });
  broken = false;
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(said).toBeHidden();
});

test("B402 an open page and what is typed in it stay when a later read fails", async ({ page }) => {
  const mia = await app.user("Mia");
  const ws = await app.workspace("Blip shop", [[mia, "owner"]]);
  await signIn(page, mia);
  await page.clock.install();
  await page.goto(`${app.url}/w/${ws}/settings`);
  const name = page.getByRole("main").getByLabel("Name");
  await name.fill("Half ty");

  // Coming back to the tab reads everything again, and the server is away.
  let failed = 0;
  await page.route("**/api/v1/**", async (route) => {
    if (route.request().url().endsWith("/workspaces")) failed++;
    await route.fulfill({ status: 500, json: {} });
  });
  await page.clock.fastForward(10_000);
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange", { bubbles: true })));
  // The first try and two more.
  await expect
    .poll(async () => {
      await page.clock.fastForward(3_000);
      return failed;
    })
    .toBeGreaterThan(2);
  await page.clock.fastForward(1_000);
  await expect(page.getByText(/couldn't load/)).toBeHidden();
  await expect(name).toHaveValue("Half ty");
  // B404: and says so, until it reads again by itself.
  const old = page.getByText("This page isn't up to date");
  await expect(old).toBeVisible();
  await expect(page.getByText(/^Some of what you see is from \d+:\d\d/)).toBeVisible();
  await page.unroute("**/api/v1/**");
  await page.clock.fastForward(31_000);
  await expect(old).toBeHidden();
  await expect(name).toHaveValue("Half ty");
});

test("B404 someone offline is told, until they are back", async ({ page, context }) => {
  const mia = await app.user("Mia");
  const ws = await app.workspace("Train shop", [[mia, "owner"]]);
  await signIn(page, mia);
  await page.goto(`${app.url}/w/${ws}/destinations`);
  await expect(page.getByRole("heading", { name: "Destinations" })).toBeVisible();
  await context.setOffline(true);
  await expect(page.getByText("You're offline")).toBeVisible();
  await context.setOffline(false);
  await expect(page.getByText("You're offline")).toBeHidden();
});

test("B405 what the keyboard moves to is never under the unpublished changes", async ({ page }) => {
  const mia = await app.user("Mia");
  const ws = await app.workspace("Keys shop", [[mia, "owner"]]);
  await signIn(page, mia);
  await addWebhook(page, ws, "orders", vendor.url);
  await page.goto(`${app.url}/w/${ws}/spend`);
  const bar = page.locator('section[aria-label="Unpublished changes"]');
  await expect(bar).toBeVisible();
  const buttons = page.getByRole("list", { name: "Ad platforms" }).getByRole("button");
  await buttons.first().focus();
  // Safari goes past links.
  const at = page.locator(":focus");
  for (let i = 0; i < 30 && !(await buttons.last().evaluate((b) => b === document.activeElement)); i++) {
    await page.keyboard.press("Tab");
    const [button, top] = [await at.boundingBox(), await bar.boundingBox()];
    expect(button!.y + button!.height).toBeLessThanOrEqual(top!.y);
  }
  await expect(buttons.last()).toBeFocused();
});
