import { expect, test } from "vitest";
import { chatgpt } from "../src/chatgpt/index.js";
import { chatgptSpend } from "../src/spend.js";

const s = { pixelId: "px_123456", apiKey: "k".padEnd(40, "x") };

test("B353 one event OpenAI refuses doesn't hold back the ones sent with it", async () => {
  const asked: { ids: string[]; dry: boolean }[] = [];
  const fetch_ = (async (url: string, init: RequestInit) => {
    expect(url).toBe("https://bzr.openai.com/v1/events?pid=px_123456");
    const body = JSON.parse(String(init.body)) as { validate_only: boolean; events: { id: string }[] };
    asked.push({ ids: body.events.map((e) => e.id), dry: body.validate_only });
    return body.events.some((e) => e.id === "bad")
      ? new Response(JSON.stringify({ error: { message: "events[0].data.amount must be an integer" } }), {
          status: 400,
        })
      : new Response("{}");
  }) as unknown as typeof fetch;
  const list = ["a", "b", "bad", "c"].map((id) => ({ id }));
  const out = await chatgpt.server!.send(list, s, { fetch: fetch_, now: () => new Date() });
  expect(out.map((r) => r.ok)).toEqual([true, true, false, true]);
  expect(out[2]).toMatchObject({ retryable: false, error: { message: "events[0].data.amount must be an integer" } });
  await chatgpt.server!.send([{ id: "t" }], s, { fetch: fetch_, now: () => new Date(), test: {} });
  expect(asked.at(-1)).toEqual({ ids: ["t"], dry: true });
});

test("B257 ChatGPT's costs are read page by page, in the account's own currency and days", async () => {
  const fetch_ = (async (url: string, init: RequestInit) => {
    expect((init.headers as Record<string, string>)["authorization"]).toBe("Bearer adv-key");
    const u = new URL(url);
    if (u.pathname === "/v1/ad_account")
      return new Response(JSON.stringify({ currency_code: "USD", timezone: "America/New_York" }));
    expect(JSON.parse(u.searchParams.get("time_ranges[]")!)).toEqual({
      type: "date_range",
      since: "2026-12-01",
      until: "2026-12-02",
      timezone: "America/New_York",
    });
    const row = (day: string, spend: number) => ({
      campaign_id: "cmpn_1",
      campaign_name: "Spring",
      readable_time: day,
      spend,
      clicks: 3,
      impressions: 90,
    });
    return new Response(
      JSON.stringify(
        u.searchParams.get("after")
          ? { data: [row("2026-12-02", 4)], has_more: false, last_id: "z" }
          : { data: [row("2026-12-01", 18.42)], has_more: true, last_id: "x" },
      ),
    );
  }) as unknown as typeof fetch;
  if (chatgptSpend.kind !== "costs") throw new Error("not a costs source");
  const out = await chatgptSpend.costs({
    from: "2026-12-01",
    to: "2026-12-02",
    settings: {},
    secrets: { apiKey: "adv-key" },
    now: new Date(),
    fetch: fetch_,
  });
  expect(out.map((c) => [c.day, c.campaignId, c.campaign, c.spend, c.currency])).toEqual([
    ["2026-12-01", "cmpn_1", "Spring", 18.42, "USD"],
    ["2026-12-02", "cmpn_1", "Spring", 4, "USD"],
  ]);
});
