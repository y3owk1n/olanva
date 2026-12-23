import { createHmac } from "node:crypto";
import { type FakeVendor, fakeVendor, via } from "@olanva/testkit";
import { type Locator, type Page, expect, test } from "@playwright/test";
import { type ConsoleApp, startConsole } from "./console.js";

// The console under test, one a test file. Set once its tests begin.
export let app: ConsoleApp;
export let vendor: FakeVendor;
export function useConsole(): void {
  test.beforeAll(async () => {
    vendor = await fakeVendor();
    app = await startConsole(via(vendor));
  });
  test.afterAll(async () => {
    await vendor.close();
    await app.close();
  });
}

export async function signIn(page: Page, u: { email: string; password: string }) {
  await page.goto(`${app.url}/sign-in`);
  await page.getByLabel("Email").fill(u.email);
  await page.getByLabel("Password").fill(u.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((url) => url.pathname !== "/sign-in");
}

export async function addWebhook(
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
export async function publish(page: Page) {
  await page.getByRole("button", { name: /^Publish/ }).click();
  // By element, as an open bar hides its region from the accessibility tree.
  await expect(page.locator('section[aria-label="Unpublished changes"]')).toHaveCount(0);
}

// Picks from a select menu. Under load the menu can open before it hears the pointer and drop
// the pick, and it hands focus back to its button as it closes. Both settle before going on.
export async function choose(page: Page, trigger: Locator, option: string) {
  const menu = page.getByRole("listbox");
  await expect(async () => {
    if (!(await menu.count())) await trigger.click();
    await menu.getByRole("option", { name: option, exact: true }).click({ timeout: 2000 });
    await expect(menu).toHaveCount(0, { timeout: 1000 });
  }).toPass();
  await expect(trigger).toBeFocused();
}

// B226: events are picked, never typed.
export async function pickEvent(page: Page, label: string, name: string) {
  await page.getByLabel(label).click();
  await page.getByPlaceholder("Search events").fill(name);
  await page.getByRole("option", { name: new RegExp(`^${name}`) }).click();
}

// The way to an event's own page, set up from nothing.
export async function trackNew(page: Page, name: string, how: RegExp) {
  await page.getByRole("button", { name: "Track something" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Something else").fill(name);
  await dialog.getByRole("button", { name: "Next" }).click();
  await dialog.getByRole("button", { name: how }).click();
  return dialog;
}

// The draft as an engineer's script would set it, through the signed-in console's session.
export const putDraft = (page: Page, ws: string, config: object) =>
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

// What an authenticator app shows for a key now (RFC 6238).
export function codeFor(secret: string): string {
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
