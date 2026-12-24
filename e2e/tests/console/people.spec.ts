import { asSystem, workspaces } from "@olanva/db";
import { expect, test } from "@playwright/test";
import { eq } from "drizzle-orm";
import { app, choose, publish, signIn, useConsole } from "../../fixtures/steps.js";

useConsole();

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
  await page.getByRole("radio", { name: "Spent the most" }).click();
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
  await page.getByRole("radio", { name: "Won 1" }).click();
  await expect(row("farah")).toContainText("RM 4,500. Counted and sent in 5 minutes");
  await page.getByRole("radio", { name: "All 2" }).click();
  await page.setViewportSize({ width: 390, height: 800 });
  await expect(row("wei")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  if (process.env["SHOTS"]) await page.screenshot({ path: `${process.env["SHOTS"]}/leads-phone.png` });
});

test("B389 over plain http, where browsers keep back the clipboard, copying and writing down a sale still work", async ({
  page,
}) => {
  // What a page opened by an address such as http://192.168.1.5:8081 is not given.
  await page.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, "clipboard", { value: undefined });
    Object.defineProperty(Crypto.prototype, "randomUUID", { value: undefined });
  });
  const mia = await app.user("Mia");
  const ws = await app.workspace("Home shop", [[mia, "owner"]]);
  await app.sources(ws);
  await signIn(page, mia);
  await page.goto(`${app.url}/w/${ws}`);
  await page.getByRole("button", { name: "Send to developer" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Create link" }).click();
  const link = dialog.getByRole("button", { name: "Copy the link" });
  await link.click();
  await expect(dialog.getByText("Copied", { exact: true })).toBeAttached();
  const url = await dialog.getByLabel("Install page").inputValue();

  await page.goto(`${app.url}/w/${ws}/offline`);
  await page.getByRole("button", { name: /^Write one down/ }).click();
  const who = dialog.getByLabel("Their email or phone");
  await who.press("ControlOrMeta+V");
  await expect(who).toHaveValue(url);
  await who.fill("ann@shop.example");
  await dialog.getByLabel("How much?").fill("16");
  await dialog.getByLabel("No, or I haven't asked").click();
  await dialog.getByRole("button", { name: "Save the sale" }).click();
  await expect(page.getByText(/^Saved\. They/)).toBeVisible();
  await app.work();

  await page.goto(`${app.url}/w/${ws}/performance`);
  await page.getByRole("button", { name: "Share" }).click();
  await page.getByRole("menuitem", { name: "Copy the headlines" }).click();
  await expect(page.getByText("Headlines copied.")).toBeVisible();
  await page.goto(`${app.url}/w/${ws}/offline`);
  await page.getByRole("button", { name: /^Write one down/ }).click();
  await who.press("ControlOrMeta+V");
  await expect(who).toHaveValue(/Orders: 1/);
});
