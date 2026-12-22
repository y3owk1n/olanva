import { AnalyticsBrowser } from "@segment/analytics-next";

// Pointed at the own-origin collector, with no Segment CDN.
const w = window as unknown as { ol: { writeKey: string }; analytics: AnalyticsBrowser };
w.analytics = AnalyticsBrowser.load(
  {
    writeKey: w.ol.writeKey,
    cdnSettings: {
      integrations: { "Segment.io": { apiKey: w.ol.writeKey, apiHost: `${location.host}/_e/v1`, protocol: "http" } },
    },
  },
  { initialPageview: false },
);
