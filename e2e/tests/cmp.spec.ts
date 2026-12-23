import { expect, test } from "@playwright/test";
import { catalogue } from "@olanva/catalogue";
import { asSystem, events } from "@olanva/db";
import { seedConfig } from "@olanva/testkit";
import { routeBatch, VersionCache } from "@olanva/worker";
import { snippet } from "../fixtures/snippet.js";
import { startSite, type Site } from "../fixtures/site.js";

// Stubs built from each CMP's documented payloads (prd/research.md). Each first reports
// a state that is not an answer, or a denial, then grants analytics and not marketing.
const CMPS = {
  tcf: {
    adapter: { adapter: "tcf", map: { analytics: [1, 8], marketing: [1, 4] } },
    stub: `window.__tcfapi = function (cmd, v, cb) {
      if (cmd !== "addEventListener") return;
      var base = { tcString: "CQ-shown", tcfPolicyVersion: 5, cmpId: 7, cmpVersion: 1, gdprApplies: true, cmpStatus: "loaded", listenerId: 1 };
      cb(Object.assign({}, base, { eventStatus: "cmpuishown", purpose: { consents: {}, legitimateInterests: { "2": true } } }), true);
      setTimeout(function () { cb(Object.assign({}, base, { tcString: "CQ-done", eventStatus: "useractioncomplete", purpose: { consents: { "1": true, "8": true }, legitimateInterests: {} } }), true); }, 300);
    };`,
    signals: { cmp: "tcf", answered: true, tcf: "CQ-done" },
  },
  gpp: {
    adapter: { adapter: "gpp", map: { analytics: [1], marketing: [1] }, optOut: ["marketing"] },
    stub: `window.__gpp = function (cmd, cb) {
      if (cmd !== "addEventListener") return;
      cb({ eventName: "listenerRegistered", listenerId: 1, data: true, pingData: { gppVersion: "1.1", cmpStatus: "loaded", signalStatus: "not ready", applicableSections: [0], parsedSections: {} } }, true);
      setTimeout(function () {
        cb({ eventName: "signalStatus", listenerId: 1, data: "ready", pingData: { gppVersion: "1.1", cmpStatus: "loaded", signalStatus: "ready", applicableSections: [7], gppString: "DBABLA~BVQqAAAAAgA.QA",
          parsedSections: { usnat: [{ Version: 1, SaleOptOutNotice: 1, SaleOptOut: 2, SharingOptOut: 2, TargetedAdvertisingOptOut: 1 }, { SubsectionType: 1, Gpc: false }] } } }, true);
      }, 300);
    };`,
    signals: { cmp: "gpp", answered: false, optedOut: ["marketing"], gpp: "DBABLA~BVQqAAAAAgA.QA" },
  },
  gcm: {
    adapter: { adapter: "gcm", map: { analytics: ["analytics_storage"], marketing: ["ad_storage"] } },
    stub: `window.dataLayer = window.dataLayer || [];
      function gtag() { dataLayer.push(arguments); }
      gtag("consent", "default", { analytics_storage: "denied", ad_storage: "denied", wait_for_update: 500 });
      // For California only, so it grants nothing here.
      gtag("consent", "default", { ad_storage: "granted", region: ["US-CA"] });
      setTimeout(function () { gtag("consent", "update", { analytics_storage: "granted" }); }, 300);`,
    signals: { cmp: "gcm", answered: true, gcm: { analytics_storage: "granted", ad_storage: "denied" } },
  },
  onetrust: {
    adapter: { adapter: "onetrust", map: { analytics: ["C0002"], marketing: ["C0004"] } },
    stub: `var bannerClosed = false;
      window.OneTrust = { IsAlertBoxClosed: function () { return bannerClosed; } };
      window.OnetrustActiveGroups = ",C0001,";
      dispatchEvent(new CustomEvent("OneTrustGroupsUpdated", { detail: ["C0001"] }));
      setTimeout(function () {
        bannerClosed = true;
        window.OnetrustActiveGroups = ",C0001,C0002,";
        dispatchEvent(new CustomEvent("OneTrustGroupsUpdated", { detail: ["C0001", "C0002"] }));
      }, 300);`,
    signals: { cmp: "onetrust", answered: true },
  },
  cookiebot: {
    adapter: { adapter: "cookiebot", map: { analytics: ["statistics"], marketing: ["marketing"] } },
    stub: `window.Cookiebot = { consent: { necessary: true, preferences: false, statistics: false, marketing: false }, hasResponse: false };
      setTimeout(function () {
        Cookiebot.consent.statistics = true; Cookiebot.hasResponse = true;
        dispatchEvent(new Event("CookiebotOnConsentReady"));
      }, 300);`,
    signals: { cmp: "cookiebot", answered: true },
  },
} as const;

const sites = new Map<string, Site>();
test.beforeAll(async () => {
  for (const [name, c] of Object.entries(CMPS)) {
    const site = await startSite();
    await seedConfig(
      site.t.db,
      site.workspaceId,
      1,
      { v: 1, consent: { purposes: ["analytics", "marketing"], adapter: c.adapter } },
      new Date(Date.now() - 1000),
    );
    site.files.set("/", {
      type: "text/html",
      body: `<!doctype html><title>Shop</title><script>${c.stub}</script>${snippet(site.writeKey)}`,
    });
    site.files.set("/next", site.files.get("/")!);
    sites.set(name, site);
  }
});
test.afterAll(async () => {
  await Promise.all([...sites.values()].map((s) => s.close()));
});

for (const [name, c] of Object.entries(CMPS)) {
  test(`B53 ${name} state read from the page maps to purposes through the configured adapter`, async ({ page }) => {
    const site = sites.get(name)!;
    // The answer that grants analytics.
    const granted = page.waitForResponse(
      (r) =>
        r.url().endsWith("/v1/consent") && JSON.parse(r.request().postData() ?? "{}").purposes?.includes("analytics"),
    );
    await page.goto(site.origin);
    await granted;
    const id = await page.evaluate(() =>
      (window as unknown as { olanva: { track(e: string): string } }).olanva.track("Signed Up"),
    );
    const versions = new VersionCache(site.t.db);
    await versions.refresh();
    const row = async () => {
      await routeBatch({ db: site.t.db, versions, catalogue, now: () => new Date() });
      return (await asSystem(site.t.db, (tx) => tx.select().from(events))).find((r) => r.eventId === id);
    };
    await expect.poll(row, { timeout: 10_000 }).toBeTruthy();
    expect(((await row())!.body as { context: { consent: unknown } }).context.consent).toEqual({
      purposes: ["necessary", "analytics"],
      signals: c.signals,
      at: expect.any(String),
    });
  });
}

// Each page answers again: a returning visitor keeps the id the first grant set, and no
// answer on the way (a consent mode default, say) withdraws it.
for (const name of Object.keys(CMPS)) {
  test(`B5 under ${name} a returning visitor keeps the same id on the next page`, async ({ page }) => {
    const site = sites.get(name)!;
    const answers: Promise<{ anonymousId: string | null }>[] = [];
    page.on("response", (r) => {
      if (r.url().endsWith("/v1/consent")) answers.push(r.json());
    });
    for (const path of ["/", "/next"]) {
      const granted = page.waitForResponse(
        (r) =>
          r.url().endsWith("/v1/consent") && JSON.parse(r.request().postData() ?? "{}").purposes?.includes("analytics"),
      );
      await page.goto(`${site.origin}${path}`);
      await granted;
      await page.waitForTimeout(800);
      // An answer can't be read once its page is left.
      await page.waitForLoadState("networkidle");
      await Promise.all(answers);
    }
    const ids = (await Promise.all(answers)).map((a) => a.anonymousId);
    const first = ids.find(Boolean);
    expect(first).toBeTruthy();
    expect(ids.slice(ids.indexOf(first!))).toEqual(ids.slice(ids.indexOf(first!)).map(() => first));
  });
}
