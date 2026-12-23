import { loadScript } from "@olanva/plugin-kit/browser";

// The Google tag under a data layer of its own, so the consent reader never mistakes Olanva's
// calls for the site's consent mode state. GA4 and Google Ads parts share one script on the page.
const LAYER = "olDataLayer";
const w = globalThis as unknown as Record<string, unknown> & { __ol_gtag?: Promise<void> };

export function gtag(..._args: unknown[]): void {
  // gtag reads Arguments objects, not arrays.
  ((w[LAYER] as unknown[] | undefined) ?? (w[LAYER] = [])).push(arguments);
}

// The first tag id loads the script, with everything denied until a part grants its own
// storage. A part loads only once its destination is allowed (B51).
export function loadGtag(
  id: string,
  config: Record<string, unknown>,
  granted: Record<string, "granted">,
): Promise<void> {
  if (!w.__ol_gtag) {
    gtag("consent", "default", {
      analytics_storage: "denied",
      ad_storage: "denied",
      ad_user_data: "denied",
      ad_personalization: "denied",
    });
    gtag("js", new Date());
    w.__ol_gtag = loadScript(`https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(id)}&l=${LAYER}`);
  }
  gtag("consent", "update", granted);
  gtag("config", id, config);
  return w.__ol_gtag;
}
