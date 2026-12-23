import { expect, test } from "vitest";
import { midnight, snapchatSpend } from "../src/snapchat-spend.js";

test("B271 Snapchat's costs are read a campaign a day, in the account's own days, with a token made for each read", async () => {
  const asked: URL[] = [];
  const fakeFetch = (async (input: string | URL, init?: RequestInit) => {
    const u = new URL(String(input));
    asked.push(u);
    if (u.host === "accounts.snapchat.com") {
      expect(new URLSearchParams(String(init?.body)).get("refresh_token")).toBe("refresh");
      return Response.json({ access_token: "hour" });
    }
    expect(init?.headers).toMatchObject({ authorization: "Bearer hour" });
    if (u.pathname.endsWith("/campaigns"))
      return Response.json({ campaigns: [{ campaign: { id: "c1", name: "Spring" } }] });
    if (u.pathname.endsWith("/stats")) {
      const point = (day: string, stats: object) => ({ start_time: `${day}T00:00:00.000-07:00`, stats });
      return Response.json({
        timeseries_stats: [
          {
            timeseries_stat: {
              breakdown_stats: {
                campaign: [
                  {
                    id: "c1",
                    timeseries: [
                      point("2026-10-30", { spend: 12_340_000, swipes: 7, impressions: 900 }),
                      point("2026-10-31", { spend: 0, swipes: 0, impressions: 0 }),
                    ],
                  },
                ],
              },
            },
          },
        ],
      });
    }
    return Response.json({ adaccounts: [{ adaccount: { currency: "USD", timezone: "America/Los_Angeles" } }] });
  }) as unknown as typeof fetch;
  if (snapchatSpend.kind !== "costs") throw new Error("not costs");
  const costs = await snapchatSpend.costs({
    from: "2026-10-30",
    to: "2026-11-02",
    settings: { adAccountId: "22225ba6-7559-4000-9663-bace8adff5f2" },
    secrets: { clientId: "id", clientSecret: "secret", refreshToken: "refresh" },
    now: new Date("2026-11-02T12:00:00Z"),
    fetch: fakeFetch,
  });
  expect(costs).toEqual([
    {
      day: "2026-10-30",
      campaignId: "c1",
      campaign: "Spring",
      channel: "Paid social",
      spend: 12.34,
      currency: "USD",
      clicks: 7,
      impressions: 900,
    },
  ]);
  // The clocks go back on the 1st.
  const q = asked.at(-1)!.searchParams;
  expect([q.get("start_time"), q.get("end_time")]).toEqual([
    "2026-10-30T00:00:00.000-07:00",
    "2026-11-03T00:00:00.000-08:00",
  ]);
  expect(midnight("2026-11-01", "America/Los_Angeles")).toBe("2026-11-01T00:00:00.000-07:00");
  expect(midnight("2026-11-01", "Asia/Kolkata")).toBe("2026-11-01T00:00:00.000+05:30");
});
