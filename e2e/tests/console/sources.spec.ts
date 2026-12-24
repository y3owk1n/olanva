import { createHmac } from "node:crypto";
import { asSystem, fxRates, sources } from "@olanva/db";
import { expect, test } from "@playwright/test";
import { eq } from "drizzle-orm";
import { addWebhook, app, publish, signIn, useConsole } from "../../fixtures/steps.js";

useConsole();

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

test("B188 a spreadsheet as Excel saves it in Europe is read, with its semicolons, commas for cents and accents", async ({
  page,
}) => {
  const mia = await app.user("Mia");
  const ws = await app.workspace("Boutique", [[mia, "owner"]]);
  await signIn(page, mia);
  await page.goto(`${app.url}/w/${ws}/offline`);
  await page.getByRole("button", { name: /^Upload a spreadsheet/ }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("CSV file").setInputFiles({
    name: "caisse.csv",
    mimeType: "text/csv",
    // Windows' own letters, one byte each.
    buffer: Buffer.from(
      "Re\u00e7u;Email;Date;Amount pay\u00e9\r\nA-1;ann@shop.example;13.12.2026;1.084,50\r\n",
      "latin1",
    ),
  });
  await expect(dialog.getByLabel("Column with the email")).toHaveText("Email");
  await expect(dialog.getByLabel("Column with the amount")).toHaveText("Amount pay\u00e9");
  await dialog.getByRole("radio", { name: "In a store" }).click();
  await dialog.getByLabel("No, or I haven't asked").click();
  await dialog.getByRole("button", { name: "Check it" }).click();
  await expect(dialog.getByRole("heading", { name: "1 sale ready to bring in" })).toBeVisible();
  await expect(dialog.getByText("$1,085, all on Dec 13, 2026.")).toBeVisible();

  await page.goto(`${app.url}/w/${ws}/import`);
  await page.getByLabel("CSV file").setInputFiles({
    name: "clients.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("Pr\u00e9nom;Email\r\nZo\u00e9;zoe@shop.example\r\n", "latin1"),
  });
  await expect(page.getByRole("row", { name: /Pr\u00e9nom/ }).getByRole("textbox")).toHaveValue("Prenom");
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

  // Excel's own file is told apart, whatever it is called, and the one there stays.
  const picker = page.getByLabel("CSV file");
  await picker.setInputFiles({ name: "orders.csv", mimeType: "text/csv", buffer: Buffer.from("PK\x03\x04zip") });
  await expect(page.getByText("That's not a CSV file yet.")).toBeVisible();
  await expect(page.getByText("people.csv")).toBeVisible();
  // Rows that are events: the guesses follow, and what was changed by hand stays.
  const orders = "PK,Order id,Email,Colour,Till\n1,T-1,cy@shop.example,red,2\n";
  await picker.setInputFiles({ name: "orders.csv", mimeType: "text/csv", buffer: Buffer.from(orders) });
  // Not held on to, so the same file can be chosen again once it is put right.
  await expect(picker).toHaveValue("");
  await page.getByLabel("What Till holds").click();
  await page.getByRole("option", { name: "Leave out" }).click();
  await expect(page.getByLabel("What Order id holds")).toHaveText("Trait");
  await page.getByRole("radio", { name: "An event a person did" }).click();
  await expect(page.getByLabel("What Order id holds")).toHaveText("Row id");
  await expect(page.getByLabel("What Colour holds")).toHaveText("Property");
  await expect(page.getByLabel("What Till holds")).toHaveText("Leave out");

  await app.work();
  const profile = await page.request.get(`${app.url}/api/v1/w/${ws}/profiles?email=ann@shop.example`);
  expect((await profile.json()).profile.traits.plan.value).toBe("gold");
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
  await page.getByRole("button", { name: `Add it, ${moved.host}` }).click();
  await expect(page.getByText(`Visits to ${moved.host} count from now on`)).toBeVisible();
  const list = page.getByRole("list", { name: "Addresses" });
  await expect(list.getByRole("listitem")).toHaveCount(2);
  await expect(page.getByRole("list", { name: "Turned away" })).toHaveCount(0);
  await list.getByRole("button", { name: `Remove ${moved.host}` }).click();
  await page.getByRole("button", { name: "Remove", exact: true }).last().click();
  await expect(list.getByRole("listitem")).toHaveCount(1);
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
