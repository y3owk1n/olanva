import { expect, test } from "@playwright/test";
import { addWebhook, app, publish, signIn, useConsole, vendor } from "../../fixtures/steps.js";

useConsole();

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
