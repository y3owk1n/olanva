import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { app, publish, signIn, useConsole, vendor } from "../../fixtures/steps.js";

useConsole();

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
