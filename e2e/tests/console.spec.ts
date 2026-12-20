import { expect, test, type Page } from "@playwright/test";
import { fakeVendor, type FakeVendor } from "@fluxwren/testkit";
import { startConsole, type ConsoleApp } from "../fixtures/console.js";

let app: ConsoleApp;
let vendor: FakeVendor;
test.beforeAll(async () => {
  app = await startConsole();
  vendor = await fakeVendor();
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

async function addWebhook(page: Page, ws: string, name: string, url: string, secret?: string) {
  await page.goto(`${app.url}/w/${ws}/destinations`);
  await page.getByRole("button", { name: "Add destination" }).click();
  await page.getByRole("button", { name: /^Webhook/ }).click();
  await page.getByLabel("Name").fill(name);
  await page.getByLabel("URL").fill(url);
  if (secret) await page.getByLabel(/Signing secret/).fill(secret);
  await page.getByRole("button", { name: "Add to draft" }).click();
  await page.waitForURL(new RegExp(`/destinations/${name}$`));
}

async function publish(page: Page) {
  await page.getByRole("button", { name: /^Publish/ }).click();
  await expect(page.getByText(/^Published version \d+$/)).toBeVisible();
}

test("B142 the console shows only the workspaces the user belongs to, with their role in each", async ({ page }) => {
  const kim = await app.user("Kim");
  const other = await app.user("Other");
  const shop = await app.workspace("Kim's shop", [[kim, "owner"]]);
  await app.workspace("Kim's agency client", [[kim, "viewer"]]);
  const hidden = await app.workspace("Someone else's shop", [[other, "owner"]]);

  await signIn(page, kim);
  const list = page.getByRole("list");
  await expect(list.getByRole("link")).toHaveText([/Kim's agency client\s*Viewer/, /Kim's shop\s*Owner/]);
  await expect(page.getByText("Someone else's shop")).toHaveCount(0);

  await page.goto(`${app.url}/w/${hidden}`);
  await expect(page).toHaveURL(`${app.url}/`);
  await page.goto(`${app.url}/w/${shop}/settings`);
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
});

test("B124 a saved vendor secret shows only that it is set and its last four characters", async ({ page }) => {
  const mia = await app.user("Mia");
  const ws = await app.workspace("Secrets shop", [[mia, "owner"]]);
  const secret = "whsec_0123456789abcdefWXYZ";
  const answers: string[] = [];
  page.on("response", async (r) => r.url().includes("/api/") && answers.push(await r.text().catch(() => "")));

  await signIn(page, mia);
  await addWebhook(page, ws, "signed", vendor.url, secret);
  await expect(page.getByText(/Set, ends in WXYZ/)).toBeVisible();
  await page.reload();
  await expect(page.getByText(/Set, ends in WXYZ/)).toBeVisible();
  expect(await page.content()).not.toContain(secret);
  expect(answers.join("\n")).not.toContain(secret);
});

test("B34 the console shows, for one event, each copy and each destination's status, payload and answer", async ({ page }) => {
  const mia = await app.user("Mia");
  const ws = await app.workspace("Event shop", [[mia, "owner"]]);
  const s = await app.sources(ws);
  await signIn(page, mia);
  await addWebhook(page, ws, "hook", vendor.url);
  await addWebhook(page, ws, "down", "http://127.0.0.1:9/in");
  await publish(page);

  const id = crypto.randomUUID();
  await s.fromWeb([{ type: "track", event: "Order Completed", messageId: id, anonymousId: "a-1" }]);
  await s.fromServer([{ type: "track", event: "Order Completed", messageId: id, userId: "u-1", context: { ip: "203.0.113.9", userAgent: "UA" } }]);
  await app.work();

  await page.goto(`${app.url}/w/${ws}/events`);
  await page.getByRole("link", { name: "Order Completed" }).first().click();
  await expect(page).toHaveURL(new RegExp(`/events/${id}$`));
  await expect(page.getByText(/^From (web|api)/)).toHaveCount(2);
  const hook = page.getByRole("listitem").filter({ hasText: /^hook\s*server\s*sent/ });
  await expect(hook).toBeVisible();
  await hook.getByText("Payload and answer").click();
  await expect(hook.getByText('"status": 200')).toBeVisible();
  // B132: the vendor's message, the field it names and the fix.
  const down = page.getByRole("listitem").filter({ hasText: /^down\s*server\s*retrying/ });
  await expect(down.getByText(/could not reach 127\.0\.0\.1:9/)).toBeVisible();
  await expect(down.getByText("Field: url")).toBeVisible();
  await expect(page.getByText("because another copy of this event was delivered").first()).toBeVisible();
});

test("B152 publishing a draft whose base is no longer published is refused, and the console offers to rebase it", async ({ page }) => {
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
  await page.getByRole("button", { name: "Roll back to this" }).click();
  await page.getByLabel("Reason").fill("two was a mistake");
  await page.getByRole("button", { name: "Roll back", exact: true }).click();
  await expect(page.getByText(/Rolled back\. Version 3 is live/)).toBeVisible();

  await page.getByRole("button", { name: "Review changes" }).click();
  await expect(page.getByText("Version 3 was published after this draft started from version 2")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Publish/ })).toBeDisabled();
  await page.getByRole("button", { name: "Rebase draft" }).click();
  await expect(page.getByText("Rebased onto the published version")).toBeVisible();
  await publish(page);
  await page.goto(`${app.url}/w/${ws}/destinations`);
  await expect(page.getByRole("link", { name: /Webhook/ })).toHaveText([/one/, /three/]);
});

test("B174 once complete, the checklist leaves home and an item that stops being true comes back as a warning", async ({ page }) => {
  const mia = await app.user("Mia");
  const ws = await app.workspace("Checklist shop", [[mia, "owner"]]);
  const s = await app.sources(ws);
  await signIn(page, mia);
  await page.goto(`${app.url}/w/${ws}`);
  await expect(page.getByRole("heading", { name: "Set up tracking" })).toBeVisible();

  const id = crypto.randomUUID();
  await s.fromWeb([{ type: "page", messageId: crypto.randomUUID(), anonymousId: "a-1" }, { type: "track", event: "Order Completed", messageId: id, anonymousId: "a-1" }]);
  await s.fromServer([{ type: "track", event: "Order Completed", messageId: id, userId: "u-1", context: { ip: "203.0.113.9", userAgent: "UA" } }]);
  await addWebhook(page, ws, "hook", vendor.url);
  await publish(page);
  await app.work();

  await page.goto(`${app.url}/w/${ws}`);
  await expect(page.getByText("Setup is complete")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Set up tracking" })).toHaveCount(0);
  await expect(page.getByRole("list", { name: "Warnings" })).toHaveCount(0);

  app.advance(2 * 3_600_000);
  try {
    await page.reload();
    await expect(page.getByText("Setup is complete")).toBeVisible();
    await expect(page.getByRole("list", { name: "Warnings" }).getByText("No page events in the last hour.")).toBeVisible();
  } finally {
    app.advance(-2 * 3_600_000);
  }
});
