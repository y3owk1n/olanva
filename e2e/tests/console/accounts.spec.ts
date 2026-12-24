import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { asSystem, events, fxRates, workspaces } from "@olanva/db";
import { type Page, expect, test } from "@playwright/test";
import { and, eq } from "drizzle-orm";
import { app, codeFor, publish, signIn, useConsole, vendor } from "../../fixtures/steps.js";
import { startConsole } from "../../fixtures/console.js";

useConsole();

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
  await expect(page.getByText("That workspace isn't one of yours.")).toBeVisible();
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
  await expect(page.getByRole("button", { name: `when access ends for ${sam.email.toLowerCase()}` })).toHaveText(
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

test("B383 a dot says something is new until What's new is opened, and it links only to pages someone has", async ({
  page,
}) => {
  const mia = await app.user("Mia");
  const own = await app.workspace("Mia's shop", [[mia, "owner"]]);
  await signIn(page, mia);
  await page.goto(`${app.url}/w/${own}`);
  const account = page.getByRole("button", { name: /^Your account/ });
  await expect(account).toHaveAccessibleName(`Your account ${mia.email.toLowerCase()}`);

  // As after an upgrade that brought them all.
  await page.evaluate(() => localStorage.setItem("ol-news-seen", "0"));
  await page.reload();
  await expect(account).toHaveAccessibleName(`Your account, with something new ${mia.email.toLowerCase()}`);
  await account.click();
  await page.getByRole("menuitem", { name: /What's new/ }).click();
  const news = page.getByRole("dialog", { name: "What's new" });
  await expect(news.getByRole("listitem").first()).toContainText("New");
  await expect(news.getByText(/^Version \d+\.\d+\.\d+$/)).toBeVisible();
  await news.getByRole("link", { name: "Open Performance" }).last().click();
  await expect(page).toHaveURL(`${app.url}/w/${own}/performance`);
  await expect(news).toHaveCount(0);
  await page.reload();
  await expect(account).toHaveAccessibleName(`Your account ${mia.email.toLowerCase()}`);

  // Outside a workspace there is no page to open.
  await page.goto(`${app.url}/tools`);
  await account.click();
  await page.getByRole("menuitem", { name: /What's new/ }).click();
  await expect(news.getByRole("listitem").first()).toBeVisible();
  await expect(news.getByRole("link", { name: /^Open / })).toHaveCount(0);
});

test("B384 a new install takes someone from the link in its logs to their first workspace", async ({ page }) => {
  const fresh = await startConsole();
  try {
    await page.goto(fresh.url);
    await expect(page.getByRole("heading", { name: "Make the first account" })).toBeVisible();
    await expect(page.getByText("docker compose logs setup")).toBeVisible();
    await page.getByLabel("Code from the server").fill("ABCD-ABCD-ABCD");
    await page.getByLabel("Your email").fill("ann@shop.example");
    await page.getByLabel("New password").fill("a long password");
    await page.getByRole("button", { name: "Make my account" }).click();
    await expect(page.getByRole("alert")).toContainText("isn't the code");

    // Opened from the link, the code is there.
    await page.goto("about:blank");
    await page.goto(`${fresh.url}/start#${fresh.firstCode}`);
    await expect(page.getByLabel("Code from the server")).toHaveValue(fresh.firstCode);
    await page.getByLabel("Your email").fill("ann@shop.example");
    await page.getByLabel("New password").fill("a long password");
    await page.getByRole("button", { name: "Make my account" }).click();
    await expect(page.getByText("Create your first workspace")).toBeVisible();

    await page.goto(`${fresh.url}/start`);
    await expect(page).toHaveURL(`${fresh.url}/`);
  } finally {
    await fresh.close();
  }
});
