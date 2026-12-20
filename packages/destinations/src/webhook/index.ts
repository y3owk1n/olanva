import { createHmac } from "node:crypto";
import { z } from "zod";
import { defineDestination, resultFromResponse, type Result } from "../module.js";

const settings = z.object({
  url: z.url().meta({ title: "URL", description: "Where to POST each batch of events." }),
  headers: z
    .record(z.string(), z.string())
    .default({})
    .refine((h) => !Object.keys(h).some((k) => k.toLowerCase() === "authorization"), {
      error: "An Authorization header is a credential. Put it under Authorization, where it is kept secret",
      params: { credential: true },
    })
    .meta({ title: "Headers", description: "Sent with every request. Anyone who can read the config sees these, so put credentials under Authorization." }),
  // A credential, so it lives in the connection, not the config (B124).
  authorization: z.string().min(1).optional().meta({ title: "Authorization", description: "Optional. Sent as the Authorization header, such as Bearer and a token." }),
  // Signs each request body with HMAC-SHA256 when set.
  signingSecret: z.string().min(16).optional().meta({ title: "Signing secret", description: "Optional. Signs each body with HMAC-SHA256 in the X-Fluxwren-Signature header." }),
});

// Posts events as they are, a batch per request: { "batch": [event, ...] }.
export const webhook = defineDestination<z.infer<typeof settings>>({
  name: "webhook",
  title: "Webhook",
  category: "other",
  settings,
  secrets: ["signingSecret", "authorization"],
  defaultPath: "server",
  map: (event) => event,
  validate: () => [],
  // A receiver of our own has no limit. Five years, so an imported history still goes (B188).
  maxEventAgeMs: 5 * 365 * 86_400_000,
  errors: [
    { match: /^HTTP 40[13]$/, field: "authorization", fix: "The receiving server refused the request. Check the destination's Authorization." },
    { match: /^HTTP 404$/, field: "url", fix: "Nothing answers at this URL. Check the destination's url." },
    { match: /^could not reach /, field: "url", fix: "The host did not answer. Check the url and that the server is up." },
  ],
  server: {
    batchSize: 100,
    async send(payloads, s, ctx) {
      const body = JSON.stringify({ batch: payloads });
      const headers: Record<string, string> = { ...s.headers, "content-type": "application/json" };
      if (s.authorization) headers["authorization"] = s.authorization;
      if (s.signingSecret) headers["x-fluxwren-signature"] = `sha256=${createHmac("sha256", s.signingSecret).update(body).digest("hex")}`;
      let result: Result;
      try {
        result = await resultFromResponse(await ctx.fetch(s.url, { method: "POST", headers, body, ...(ctx.signal ? { signal: ctx.signal } : {}) }), ctx.now);
      } catch (err) {
        result = { ok: false, retryable: true, error: { message: `could not reach ${new URL(s.url).host}: ${String(err)}` } };
      }
      return payloads.map(() => result);
    },
  },
});

export const fixtures = [
  {
    name: "a track event goes out unchanged",
    settings: { url: "https://hooks.example/fw", headers: {} },
    event: { type: "track", event: "Order Completed", messageId: "m1", anonymousId: "a1", properties: { total: 10 } },
    expected: { type: "track", event: "Order Completed", messageId: "m1", anonymousId: "a1", properties: { total: 10 } },
  },
];
