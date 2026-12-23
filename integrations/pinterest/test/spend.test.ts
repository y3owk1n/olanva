import { expect, test } from "vitest";
import { pinterestSpend } from "../src/pinterest-spend.js";

test("B271 Pinterest's costs are read a campaign a day, those put away too", async () => {
  const fakeFetch = (async (input: string | URL, init?: RequestInit) => {
    const u = new URL(String(input));
    expect(init?.headers).toMatchObject({ authorization: "Bearer pina" });
    if (u.pathname.endsWith("/campaigns/analytics")) {
      expect(u.searchParams.get("campaign_ids")).toBe("11,12");
      return Response.json([
        {
          CAMPAIGN_ID: 11,
          DATE: "2026-12-01",
          SPEND_IN_MICRO_DOLLAR: 5_500_000,
          TOTAL_CLICKTHROUGH: 3,
          TOTAL_IMPRESSION: 70,
        },
        { CAMPAIGN_ID: 12, DATE: "2026-12-01" },
      ]);
    }
    if (u.pathname.endsWith("/campaigns")) {
      expect(u.searchParams.get("entity_statuses")).toContain("ARCHIVED");
      return u.searchParams.get("bookmark")
        ? Response.json({ items: [{ id: "12", name: "Old" }], bookmark: null })
        : Response.json({ items: [{ id: "11", name: "Spring" }], bookmark: "b1" });
    }
    return Response.json({ currency: "GBP" });
  }) as unknown as typeof fetch;
  if (pinterestSpend.kind !== "costs") throw new Error("not costs");
  const costs = await pinterestSpend.costs({
    from: "2026-12-01",
    to: "2026-12-02",
    settings: { adAccountId: "549755885175" },
    secrets: { accessToken: "pina" },
    now: new Date("2026-12-02T12:00:00Z"),
    fetch: fakeFetch,
  });
  expect(costs).toEqual([
    {
      day: "2026-12-01",
      campaignId: "11",
      campaign: "Spring",
      channel: "Paid social",
      spend: 5.5,
      currency: "GBP",
      clicks: 3,
      impressions: 70,
    },
  ]);
});
