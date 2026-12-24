import { readFile } from "node:fs/promises";
import { adCosts, adSplits, asSystem, pageTests, shortLinks, sources } from "@olanva/db";
import { expect, test } from "@playwright/test";
import { and, eq, sql } from "drizzle-orm";
import { app, signIn, trackNew, useConsole } from "../../fixtures/steps.js";

useConsole();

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
  await page.getByRole("radio", { name: "Leads", exact: true }).click();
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
  await page.getByRole("radio", { name: "Leads", exact: true }).click();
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
  await page.getByRole("radio", { name: "Countries" }).click();
  await page.getByRole("table", { name: "Countries" }).getByRole("button", { name: "Singapore" }).click();
  await expect(numbers).toContainText("$40");
  await page.getByRole("button", { name: "Other dates" }).click();
  await page.getByRole("button", { name: "Yesterday" }).click();
  await expect(page.getByText(/^Nobody came that way in/)).toBeVisible();
  await page.goBack();
  await page.goto(`${app.url}/w/${ws}/performance?days=1&only.country=SG`);
  await expect(numbers).toContainText("$40");
  await page.getByRole("button", { name: "Stop showing only Singapore" }).click();
  await page.getByRole("radio", { name: "Times" }).click();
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
  await page.getByRole("radio", { name: "Your sites" }).click();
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
  // A long address in it is cut short, and doesn't push the page wider than the phone.
  await asSystem(app.t.db, (tx) =>
    tx
      .update(pageTests)
      .set({ a: "https://a-shop-with-a-very-long-name-of-its-own.example/spring" })
      .where(eq(pageTests.workspaceId, ws)),
  );
  await page.reload();
  await expect(run).toContainText("a-shop-with-a-very-long-name-of-its-own.example");
  for (const width of [390, 768]) {
    await page.setViewportSize({ width, height: 800 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  }
  await run.getByRole("button", { name: "Keep this page, shop.example/spring-2" }).click();
  await page.getByRole("button", { name: "Keep this page", exact: true }).last().click();
  await expect(run).toContainText("Ended");
  await expect(run).toContainText("kept");

  // It is in the history in words, and fits a phone there.
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto(`${app.url}/w/${ws}/history`);
  await page.getByRole("tab", { name: "Who did what" }).click();
  await expect(page.getByRole("cell", { name: "Ended a page test" })).toBeVisible();
  await expect(page.getByRole("cell", { name: "Started a page test" })).toBeVisible();
  await expect(page.getByRole("cell", { name: "Added a landing page" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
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

test("B382 a marketer opens a campaign to see which ad pays for itself", async ({ page }) => {
  const mia = await app.user("Mia");
  const ws = await app.workspace("Each ad", [[mia, "owner"]]);
  const { fromWeb, consent, web } = await app.sources(ws);
  const from = (content?: string) => ({
    campaign: { source: "facebook", medium: "paid_social", name: "spring", ...(content && { content }) },
    page: { url: "https://shop.example/", referrer: "" },
  });
  for (const [who, ad, value] of [
    ["x1", "901", 240],
    ["x2", undefined, 30],
  ] as const) {
    const { cookie, anonymousId, context } = await consent(["analytics"]);
    const event = { anonymousId, context: { ...context, ...from(ad) } };
    expect(
      (
        await fromWeb(
          [
            { type: "page", messageId: `p-${who}`, ...event },
            {
              type: "track",
              event: "Order Completed",
              messageId: `o-${who}`,
              ...event,
              properties: { order_id: who, value, currency: "USD" },
            },
          ],
          cookie,
        )
      ).status,
    ).toBe(200);
  }
  await app.work();
  const cost = {
    workspaceId: ws,
    sourceId: web.sourceId,
    platform: "meta",
    day: new Date().toISOString().slice(0, 10),
    campaignId: "1",
    currency: "USD",
  };
  const ad = { ...cost, groupId: "s1", group: "Broad", clicks: 12 };
  await asSystem(app.t.db, async (tx) => {
    await tx.insert(adCosts).values({ ...cost, channel: "Paid social", campaign: "spring", spend: 100 });
    await tx.insert(adSplits).values([
      { ...ad, adId: "901", ad: "Carousel", spend: 60 },
      { ...ad, adId: "902", ad: "Old video", spend: 40, groupId: "s2", group: "Women 25 to 40" },
    ]);
  });
  await signIn(page, mia);
  await page.goto(`${app.url}/w/${ws}/performance`);
  await page.getByRole("button", { name: "See its ads, spring" }).click();
  const ads = page.getByRole("list", { name: "spring, by ad" }).getByRole("listitem");
  await expect(ads.nth(0)).toContainText("Carousel");
  await expect(ads.nth(0)).toContainText("4.0x");
  // Half the orders don't say which ad, so neither ad is judged.
  await expect(ads.nth(0)).toContainText("at least, 1 order");
  await expect(ads.nth(1)).toContainText("Can't tell");
  await expect(page.getByText("1 order, $30, came from this campaign")).toBeVisible();
  await expect(page.getByText("utm_content={{ad.id}}")).toBeVisible();
  await page.setViewportSize({ width: 390, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  if (process.env["SHOTS"]) await page.screenshot({ path: `${process.env["SHOTS"]}/each-ad.png`, fullPage: true });
  await page.getByRole("radio", { name: "Ad sets" }).click();
  await expect(page.getByRole("list", { name: "spring, by ad set" })).toContainText("Women 25 to 40");
});

test("B403 pressing a button twice makes one thing", async ({ page }) => {
  const mia = await app.user("Mia");
  const ws = await app.workspace("Twice shop", [[mia, "owner"]]);
  await signIn(page, mia);
  // As on a slow connection.
  await page.route(/\/(notes|shares|keys)$/, async (route) => {
    if (route.request().method() === "POST") await new Promise((r) => setTimeout(r, 400));
    await route.continue();
  });
  const made = async (what: "shares" | "keys") => {
    const r = await page.request.get(`${app.url}/api/v1/w/${ws}/${what}`);
    return ((await r.json()) as Record<string, unknown[]>)[what]!.length;
  };
  await page.goto(`${app.url}/w/${ws}/performance`);
  await page.getByRole("button", { name: "Client link" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Who is it for").fill("The owner");
  await dialog.getByRole("button", { name: "Make a link" }).dblclick();
  await expect(dialog.getByRole("list", { name: "Client links" }).getByRole("listitem")).toHaveCount(1);
  expect(await made("shares")).toBe(1);

  await page.goto(`${app.url}/w/${ws}/settings?tab=assistant`);
  await page.getByRole("button", { name: "Connect an assistant" }).dblclick();
  await expect(page.getByRole("button", { name: "Connect an assistant" })).toBeHidden();
  expect(await made("keys")).toBe(1);
});

test("B252 a company is found by anyone who works there, and opens to all of them", async ({ page }) => {
  const mia = await app.user("Mia");
  const ws = await app.workspace("Agency", [[mia, "owner"]]);
  const s = await app.sources(ws);
  await s.fromServer(
    Array.from({ length: 8 }, (_, i) => [
      { type: "identify", messageId: `who-${i}`, userId: `u${i}`, traits: { email: `p${i}@acme.example` } },
      { type: "track", event: "Lead Created", messageId: `lead-${i}`, userId: `u${i}` },
    ]).flat(),
  );
  await app.work();
  await signIn(page, mia);
  await page.goto(`${app.url}/w/${ws}/companies`);
  const list = page.getByRole("list", { name: "Companies" });
  await expect(list).toContainText("8 people");
  const find = page.getByLabel("Find a company or person");
  await find.fill("nobody@nowhere");
  await expect(page.getByText("No company matches.")).toBeVisible();
  // Whoever the list doesn't carry is found too.
  for (const i of [0, 7]) {
    await find.fill(`p${i}@acme`);
    await expect(list).toContainText("8 people");
  }

  // The others are read as it opens, and it says so when they can't be.
  await page.route("**/companies/people?*", (route) => route.fulfill({ status: 500, json: {} }));
  await list.getByRole("button", { name: /^Acme/ }).click();
  const people = page.getByRole("list", { name: "People at Acme" }).getByRole("link");
  await expect(people).toHaveCount(5);
  await expect(page.getByText("The others couldn't be read just now")).toBeVisible({ timeout: 15_000 });
  await page.unroute("**/companies/people?*");
  await page.reload();
  await list.getByRole("button", { name: /^Acme/ }).click();
  await expect(people).toHaveCount(8);
});
