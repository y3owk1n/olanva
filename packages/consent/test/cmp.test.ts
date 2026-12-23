import { expect, test } from "vitest";
import { fromCmp, granted, policy, type Adapter } from "../src/index.js";

const purposes = ["analytics", "marketing"];
const under = (adapter: Adapter) => policy({ purposes, adapter, gpc: { deny: ["marketing"] } });

test("B53 a TCF state maps to purposes through the configured adapter", () => {
  const p = under({ adapter: "tcf", map: { analytics: [1, 8, 9], marketing: [1, 3, 4] } });
  // As __tcfapi reports it: keyed by purpose id, a missing key is no consent.
  expect(
    fromCmp(p, { adapter: "tcf", gdprApplies: true, consents: { "1": true, "8": true, "9": true, "3": true } }),
  ).toEqual(["analytics"]);
  expect(fromCmp(p, { adapter: "tcf", gdprApplies: true, consents: {} })).toEqual([]);
  // Outside the GDPR the CMP sends no purpose data.
  expect(fromCmp(p, { adapter: "tcf", gdprApplies: false, consents: {} })).toEqual(purposes);
});

test("B53 a GPP state maps its EU section through the TCF map and its US sections through the opt-outs", () => {
  const p = under({ adapter: "gpp", map: { analytics: [1, 8], marketing: [1, 4] }, optOut: ["marketing"] });
  const eu = Array.from({ length: 24 }, (_, i) => i === 0 || i === 7);
  // IAB's library gives one object, the spec an array of segments.
  expect(fromCmp(p, { adapter: "gpp", applicable: [2], sections: { tcfeuv2: { PurposeConsents: eu } } })).toEqual([
    "analytics",
  ]);
  expect(
    fromCmp(p, { adapter: "gpp", applicable: [2], sections: { tcfeuv2: [{ PurposeConsent: eu.map(Number) }] } }),
  ).toEqual(["analytics"]);
  expect(
    fromCmp(p, {
      adapter: "gpp",
      applicable: [7],
      sections: {
        usnat: [{ Version: 2, SaleOptOut: 2, SharingOptOut: 2, TargetedAdvertisingOptOut: 2 }, { Gpc: false }],
      },
    }),
  ).toEqual(purposes);
  expect(
    fromCmp(p, {
      adapter: "gpp",
      applicable: [7],
      sections: { usnat: { SaleOptOut: 2, TargetedAdvertisingOptOut: 1 } },
    }),
  ).toEqual(["analytics"]);
  expect(fromCmp(p, { adapter: "gpp", applicable: [7], sections: { usnat: [{ Version: 3, MspaOptOut: 1 }] } })).toEqual(
    ["analytics"],
  );
  expect(fromCmp(p, { adapter: "gpp", applicable: [-1], sections: {} })).toEqual(purposes);
  // A section it does not read (Canada here) or none at all grants nothing.
  expect(fromCmp(p, { adapter: "gpp", applicable: [5], sections: { tcfcav1: {} } })).toEqual([]);
  expect(fromCmp(p, { adapter: "gpp", applicable: [], sections: {} })).toEqual([]);
});

test("B53 Google consent mode, OneTrust and Cookiebot states map to purposes through the configured adapter", () => {
  const gcm = under({
    adapter: "gcm",
    map: { analytics: ["analytics_storage"], marketing: ["ad_storage", "ad_user_data"] },
  });
  expect(
    fromCmp(gcm, {
      adapter: "gcm",
      state: { analytics_storage: "granted", ad_storage: "granted", ad_user_data: "denied" },
    }),
  ).toEqual(["analytics"]);
  // A signal never set is not granted.
  expect(fromCmp(gcm, { adapter: "gcm", state: { analytics_storage: "granted", ad_storage: "granted" } })).toEqual([
    "analytics",
  ]);

  const ot = under({ adapter: "onetrust", map: { analytics: ["C0002"], marketing: ["C0004"] } });
  expect(fromCmp(ot, { adapter: "onetrust", groups: ["C0001", "C0002"] })).toEqual(["analytics"]);

  const cb = under({ adapter: "cookiebot", map: { analytics: ["statistics"], marketing: ["marketing"] } });
  expect(
    fromCmp(cb, { adapter: "cookiebot", consent: { necessary: true, statistics: false, marketing: true } }),
  ).toEqual(["marketing"]);
});

test("B54 GPC removes the purposes in gpc.deny from what an answer grants", () => {
  const p = under({ adapter: "api" });
  expect(granted(p, ["analytics", "marketing", "unlisted"], false)).toEqual(["necessary", "analytics", "marketing"]);
  expect(granted(p, ["analytics", "marketing"], true)).toEqual(["necessary", "analytics"]);
});
