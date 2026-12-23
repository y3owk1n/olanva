// What a browser or the shop's own backend sends the collector.
import { randomUUID } from "node:crypto";
import { collect, now } from "./stage.ts";

export type Ctx = { site: Record<string, string>; web: string; backend: { writeKey: string; secret: string } };
export type Action = { at: number; run: (c: Ctx) => Promise<void> };
export type Browser = { cookie: string; anonymousId: string | null; consent: unknown };

async function expectOk(r: Response) {
  if (!r.ok) throw new Error(`collector answered ${r.status}: ${await r.text()}`);
  return r;
}

const stamped = (event: Record<string, unknown>) => ({
  messageId: randomUUID(),
  timestamp: now().toISOString(),
  ...event,
});

// As the SDK's olanva.consent() sends it.
export async function answerConsent(c: Ctx, purposes: string[]): Promise<Browser> {
  const signals = { cmp: "api", answered: true };
  const r = await expectOk(
    await collect("/v1/consent", {
      method: "POST",
      headers: c.site,
      body: JSON.stringify({ writeKey: c.web, purposes, signals }),
    }),
  );
  return {
    cookie: r.headers
      .getSetCookie()
      .map((x) => x.split(";")[0])
      .join("; "),
    anonymousId: ((await r.json()) as { anonymousId: string | null }).anonymousId,
    consent: { purposes: ["necessary", ...purposes], signals },
  };
}

export async function fromBrowser(c: Ctx, browser: Browser, event: Record<string, unknown>) {
  await expectOk(
    await collect("/v1/batch", {
      method: "POST",
      headers: { ...c.site, cookie: browser.cookie },
      body: JSON.stringify({ writeKey: c.web, batch: [stamped(event)] }),
    }),
  );
}

export async function fromBackend(c: Ctx, event: Record<string, unknown>) {
  await expectOk(
    await collect("/v1/batch", {
      method: "POST",
      headers: { authorization: `Basic ${btoa(`${c.backend.writeKey}:${c.backend.secret}`)}` },
      body: JSON.stringify({ batch: [stamped(event)] }),
    }),
  );
}
