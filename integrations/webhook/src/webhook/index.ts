import { createHmac } from "node:crypto";
import { z } from "zod";
import { defineDestination, resultFromResponse, type Result } from "@olanva/plugin-kit";

const settings = z.object({
  url: z.url().meta({ title: "URL", description: "Where to POST events." }),
  headers: z
    .record(z.string(), z.string())
    .default({})
    .refine((h) => !Object.keys(h).some((k) => k.toLowerCase() === "authorization"), {
      error: "An Authorization header is a credential. Put it under Authorization, where it is kept secret",
      params: { credential: true },
    })
    .meta({
      title: "Headers",
      description:
        "Sent with every request. Anyone who can read the config sees these, so put credentials under Authorization.",
    }),
  // A credential, so it lives in the connection, not the config (B124).
  authorization: z.string().min(1).optional().meta({
    title: "Authorization",
    description: "Optional. Sent as the Authorization header, such as Bearer and a token.",
  }),
  // Signs each request body with HMAC-SHA256 when set.
  signingSecret: z.string().min(16).optional().meta({
    title: "Signing secret",
    description: "Optional. Signs each body with HMAC-SHA256 in the X-Olanva-Signature header.",
  }),
  // B230: for receivers such as Zapier that take one event at a time.
  each: z.boolean().default(false).meta({
    title: "One event per request",
    description:
      "For tools like Zapier, Make or n8n that read one event at a time. Events can arrive out of order. Off sends up to 100 at once as { batch: [...] }.",
  }),
});

// Posts events as they are, a batch per request as { "batch": [event, ...] }, or one per request.
export const webhook = defineDestination<z.infer<typeof settings>>({
  name: "webhook",
  title: "Webhook",
  category: "other",
  settings,
  secrets: ["signingSecret", "authorization"],
  defaultPath: "server",
  // B127: a test goes to the live URL, flagged so the receiver can tell it apart.
  testMode: "marked",
  map: (event) => event,
  validate: () => [],
  // A receiver of our own has no limit. Five years, so an imported history still goes (B188).
  maxEventAgeMs: 5 * 365 * 86_400_000,
  errors: [
    {
      match: /^HTTP 40[13]$/,
      field: "authorization",
      fix: "The receiving server refused the request. Check the destination's Authorization.",
    },
    { match: /^HTTP 404$/, field: "url", fix: "Nothing answers at this URL. Check the destination's url." },
    {
      match: /OLANVA_PRIVATE_HOSTS/,
      field: "url",
      fix: "Use an address the internet can reach, or ask whoever runs Olanva to allow this one.",
    },
    {
      match: /^could not reach /,
      field: "url",
      fix: "The host did not answer. Check the url and that the server is up.",
    },
  ],
  server: {
    batchSize: 100,
    async send(payloads, s, ctx) {
      const test = ctx.test ? { test: true } : {};
      const post = async (data: unknown): Promise<Result> => {
        const body = JSON.stringify(data);
        const headers: Record<string, string> = { ...s.headers, "content-type": "application/json" };
        if (s.authorization) headers["authorization"] = s.authorization;
        if (s.signingSecret)
          headers["x-olanva-signature"] = `sha256=${createHmac("sha256", s.signingSecret).update(body).digest("hex")}`;
        if (ctx.test) headers["x-olanva-test"] = "true";
        try {
          return await resultFromResponse(
            await ctx.fetch(s.url, { method: "POST", headers, body, ...(ctx.signal ? { signal: ctx.signal } : {}) }),
            ctx.now,
          );
        } catch (err) {
          return {
            ok: false,
            retryable: true,
            error: { message: `could not reach ${new URL(s.url).host}: ${String(err)}` },
          };
        }
      };
      if (s.each) {
        // Ten at a time, so a slow receiver still takes a full batch inside the send timeout.
        const out: Result[] = [];
        let next = 0;
        const lane = async () => {
          for (let i = next++; i < payloads.length; i = next++)
            out[i] = await post({ ...(payloads[i] as object), ...test });
        };
        await Promise.all(Array.from({ length: Math.min(10, payloads.length) }, lane));
        return out;
      }
      const result = await post({ batch: payloads, ...test });
      return payloads.map(() => result);
    },
  },
});

export const fixtures = [
  {
    name: "a track event goes out unchanged",
    settings: { url: "https://hooks.example/ol", headers: {} },
    event: { type: "track", event: "Order Completed", messageId: "m1", anonymousId: "a1", properties: { total: 10 } },
    expected: {
      type: "track",
      event: "Order Completed",
      messageId: "m1",
      anonymousId: "a1",
      properties: { total: 10 },
    },
  },
];
