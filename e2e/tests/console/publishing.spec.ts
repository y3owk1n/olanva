import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { addWebhook, app, publish, signIn, useConsole, vendor } from "../../fixtures/steps.js";

useConsole();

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
