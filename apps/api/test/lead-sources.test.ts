import { createHmac } from "node:crypto";
import { adCosts, asSystem } from "@olanva/db";
import { createIngest } from "@olanva/ingest";
import { seedSource } from "@olanva/testkit";
import { pullSources } from "@olanva/worker";
import { expect, test } from "vitest";
import { app, clock, h, route, setClock, useApp, vendor } from "./connected.js";

useApp();

test("B375 a booking told of by the page and by the calendar app is one lead, about one person, whichever comes first", async () => {
  vendor.requests.length = 0;
  vendor.respond(
    {
      status: 200,
      body: {
        resource: {
          uri: "https://api.calendly.com/users/U1",
          current_organization: "https://api.calendly.com/organizations/O1",
        },
      },
    },
    { status: 201, body: { resource: { state: "active" } } },
  );
  const s = await app("calendly-people", { token: "cal-token" });
  // Calendly was told where to send by itself, with a key of ours to sign by.
  const asked = vendor.requests.at(-1)!;
  expect(asked.path).toBe("/webhook_subscriptions");
  expect(asked.body).toMatchObject({
    url: expect.stringMatching(/^https:\/\/collect\.test\/v1\/hooks\//),
    events: ["invitee.created"],
    scope: "user",
    user: "https://api.calendly.com/users/U1",
    organization: "https://api.calendly.com/organizations/O1",
  });
  const now = () => Math.floor(clock.getTime() / 1000);
  const booked = (uri: string, email: string, more: object = {}, key = asked.body.signing_key) => {
    const body = JSON.stringify({
      event: "invitee.created",
      payload: {
        uri,
        email,
        name: "Kim Lee",
        created_at: clock.toISOString(),
        scheduled_event: { name: "Intro" },
        tracking: {},
        ...more,
      },
    });
    return s.send(body, {
      "calendly-webhook-signature": `t=${now()},v1=${createHmac("sha256", key).update(`${now()}.${body}`).digest("hex")}`,
    });
  };
  const site = await seedSource(h.t.db, "server", [], s.ws, "site");
  const ingest = createIngest(h.t.db, { now: () => clock });
  const onPage = (uri: string, anonymousId: string) =>
    ingest.request("/v1/batch", {
      method: "POST",
      headers: { authorization: `Basic ${btoa(`${site.writeKey}:${site.secret}`)}` },
      body: JSON.stringify({
        batch: [
          {
            type: "track",
            event: "Lead Created",
            dedupKey: uri,
            anonymousId,
            properties: { form: "acme/intro" },
            context: { consent: { purposes: ["necessary", "analytics"] } },
          },
        ],
      }),
    });
  const [a, b] = ["https://api.calendly.com/i/A", "https://api.calendly.com/i/B"];
  expect((await booked(a, "kim@shop.example", {}, "other")).status).toBe(401);
  await onPage(a, "v-a");
  await route();
  await booked(a, "kim@shop.example");
  await booked(b, "lu@shop.example");
  await route();
  await onPage(b, "v-b");
  expect(
    await (await booked("https://api.calendly.com/i/C", "kim@shop.example", { old_invitee: a })).json(),
  ).toMatchObject({ ignored: expect.any(String) });
  await route();
  expect(new Set((await s.events("Lead Created")).map((e) => e.eventId)).size).toBe(2);
  for (const [visitor, email] of [
    ["v-a", "kim@shop.example"],
    ["v-b", "lu@shop.example"],
  ]) {
    const { profile } = (await s.mia.get(`${s.path}/profiles?anonymous_id=${visitor}`)).body;
    expect(profile.identifiers.map((i: any) => i.value)).toContain(email);
  }

  // What the app refuses is shown, and nothing is left connected.
  vendor.respond({ status: 401, body: { message: "The access token is invalid" } });
  await s.mia.put(`${s.path}/connections/two`, { module: "calendly-people", secrets: { token: "bad" } });
  const refused = await s.mia.post(`${s.path}/sources`, {
    name: "two",
    type: "connector",
    module: "calendly-people",
    connection: "two",
  });
  expect([refused.status, refused.body.error.message]).toEqual([
    400,
    expect.stringContaining("doesn't accept this token"),
  ]);
  expect((await s.mia.get(`${s.path}/sources`)).body.sources.map((x: any) => x.name)).not.toContain("two");
});

test("B376 a lead from a form in an ad, a call or a form app is a lead of the ad or link that brought it, though the site never saw them", async () => {
  const [lead] = [
    async (s: Awaited<ReturnType<typeof app>>) =>
      await Promise.all((await s.events("Lead Created")).map(async (e) => (await s.body(e.eventId)).copies[0].body)),
  ];
  const at = new Date(clock.getTime() - 60_000).toISOString();

  const google = await app("google-lead-forms", { key: "a-long-key" }, { told: true });
  // Its campaign goes by its name once Google's costs are read.
  const other = await google.mia.post(`${google.path}/sources`, { name: "costs", type: "server" });
  await asSystem(h.t.db, (tx) =>
    tx.insert(adCosts).values({
      workspaceId: google.ws,
      sourceId: other.body.source.id,
      day: at.slice(0, 10),
      campaignId: "77",
      campaign: "Dental spring",
      platform: "google",
      channel: "Paid search",
      spend: 5,
      currency: "USD",
    }),
  );
  const form = (more: object) =>
    google.send(
      JSON.stringify({
        lead_id: "L1",
        google_key: "a-long-key",
        gcl_id: "G-1",
        campaign_id: 77,
        form_id: 9,
        lead_submit_time: at,
        user_column_data: [
          { column_id: "FULL_NAME", string_value: "Ann Lee" },
          { column_id: "EMAIL", string_value: "ann@shop.example" },
          { column_id: "PHONE_NUMBER", string_value: "+60123456789" },
        ],
        ...more,
      }),
      {},
    );
  expect((await form({ google_key: "wrong" })).status).toBe(401);
  await expect((await form({ is_test: true })).json()).resolves.toMatchObject({ ignored: "a test lead" });
  await form({});
  await form({});
  await route();
  expect(await lead!(google)).toEqual([
    expect.objectContaining({
      properties: { form: "Google Ads", form_id: "9" },
      context: expect.objectContaining({
        traits: { email: "ann@shop.example", phone: "+60123456789", firstName: "Ann", lastName: "Lee" },
        clickIds: { gclid: "G-1" },
        campaign: { source: "google", medium: "cpc", id: "77", name: "Dental spring" },
      }),
    }),
  ]);
  expect((await google.mia.get(`${google.path}/profiles?email=ann@shop.example`)).body.profile.consent).toMatchObject({
    marketing: { granted: true },
  });
  expect(
    (await google.mia.get(`${google.path}/performance?days=7&view=leads`)).body.channels.find(
      (c: any) => c.channel === "Paid search",
    ),
  ).toBeTruthy();

  const rail = await app("callrail", { signingKey: "k" });
  const call = (o: object) => {
    const body = JSON.stringify({
      resource_id: "CAL1",
      direction: "inbound",
      first_call: true,
      customer_phone_number: "+17705551234",
      customer_name: "DENVER CO",
      start_time: at,
      duration: 90,
      answered: true,
      gclid: "G-2",
      landing_page_url: "https://pests.example/?gclid=G-2",
      source: "Google Ads",
      medium: "cpc",
      ...o,
    });
    return rail.send(body, { "signature-256": createHmac("sha256", "k").update(body).digest("base64") });
  };
  await call({});
  await expect((await call({ resource_id: "CAL2", first_call: false })).json()).resolves.toMatchObject({
    ignored: "someone who called before",
  });
  // Marked good later, it is the same call, a step further.
  await call({ lead_status: "good_lead", changes: ["lead_status"] });
  await route();
  expect(await lead!(rail)).toEqual([
    expect.objectContaining({
      properties: { form: "Phone call", duration: 90, answered: true },
      context: expect.objectContaining({ clickIds: { gclid: "G-2" }, arrived: true }),
    }),
  ]);
  expect(await rail.events("Lead Qualified")).toHaveLength(1);

  const typeform = await app("typeform-people", { signingSecret: "tf" });
  const answered = JSON.stringify({
    event_type: "form_response",
    form_response: {
      form_id: "abc",
      token: "T1",
      submitted_at: at,
      hidden: { utm_source: "newsletter", utm_medium: "email" },
      definition: { title: "Quote" },
      answers: [
        { type: "text", text: "secret" },
        { type: "email", email: "jo@shop.example" },
      ],
    },
  });
  expect(
    (
      await typeform.send(answered, {
        "typeform-signature": `sha256=${createHmac("sha256", "tf").update(answered).digest("base64")}`,
      })
    ).status,
  ).toBe(200);
  const cal = await app("calcom-people", { signingSecret: "cc" });
  const meeting = JSON.stringify({
    triggerEvent: "BOOKING_CREATED",
    createdAt: at,
    payload: {
      uid: "u1",
      type: "intro",
      title: "Intro between A and B",
      attendees: [{ email: "bo@shop.example", name: "Bo Tan" }],
    },
  });
  expect((await cal.send(meeting, { "x-cal-signature-256": "no-secret-provided" })).status).toBe(401);
  expect(
    (await cal.send(meeting, { "x-cal-signature-256": createHmac("sha256", "cc").update(meeting).digest("hex") }))
      .status,
  ).toBe(200);
  await route();
  const [t] = await lead!(typeform);
  expect(t).toMatchObject({
    properties: { form: "Quote", form_id: "abc" },
    context: { traits: { email: "jo@shop.example" }, campaign: { source: "newsletter", medium: "email" } },
  });
  expect(JSON.stringify(t)).not.toContain("secret");
  expect(await lead!(cal)).toEqual([
    expect.objectContaining({
      properties: { form: "intro" },
      context: expect.objectContaining({ traits: { email: "bo@shop.example", firstName: "Bo", lastName: "Tan" } }),
    }),
  ]);
});

test("B378 a webhook from any app is read by what its fields are called, once, and what isn't for it is left out", async () => {
  const at = new Date(clock.getTime() - 60_000).toISOString();
  const got = async (s: Awaited<ReturnType<typeof app>>, name: string) =>
    Promise.all((await s.events(name)).map(async (e) => (await s.body(e.eventId)).copies[0].body));

  const zap = await app("any-webhook", {});
  const lead = JSON.stringify({
    id: "row-1",
    created: at,
    "Full Name": "Ann Lee",
    "Work e-mail": "ann@shop.example",
    phone_number: "+1 415 555 0107",
    notes: "a private remark",
    page_url: "https://shop.example/quote?utm_source=facebook&utm_medium=paid_social&utm_campaign=Spring&fbclid=F1",
  });
  expect((await zap.send(lead, {})).status).toBe(200);
  await zap.send(lead, {});
  await expect((await zap.send(JSON.stringify({ hello: "world" }), {})).json()).resolves.toMatchObject({
    rejected: expect.stringContaining("nothing in it says who it was"),
  });
  await route();
  const [first, ...more] = await got(zap, "Lead Created");
  expect(more).toEqual([]);
  expect(first).toMatchObject({
    context: {
      traits: { email: "ann@shop.example", phone: "+1 415 555 0107", firstName: "Ann", lastName: "Lee" },
      clickIds: { fbclid: "F1" },
      campaign: { source: "facebook", medium: "paid_social", name: "Spring" },
      arrived: true,
    },
  });
  expect(JSON.stringify(first)).not.toContain("private");

  // A checkout that posts a form, counts in cents and sends its other news here too.
  const shop = await app(
    "any-webhook",
    {},
    { event: "Order Completed", cents: true, currency: "usd", when: "event=order.success" },
  );
  const form = (o: Record<string, string>) =>
    shop.send(new URLSearchParams(o).toString(), { "content-type": "application/x-www-form-urlencoded" });
  await expect((await form({ event: "order.pending", "customer[email]": "bo@shop.example" })).json()).resolves.toEqual({
    ok: true,
    ignored: "not what this source is for",
  });
  await form({
    event: "order.success",
    "data[order_id]": "O-7",
    "data[total]": "2599",
    "data[items][0][price]": "1300",
    "data[customer][id]": "c-1",
    "data[customer][email]": "bo@shop.example",
    "merchant[email]": "shop@shop.example",
  });
  await route();
  expect(await got(shop, "Order Completed")).toEqual([
    expect.objectContaining({
      properties: { order_id: "O-7", value: 25.99, currency: "USD" },
      context: expect.objectContaining({ traits: { email: "bo@shop.example" } }),
    }),
  ]);
});

test("B376 a lead from the form in a Facebook or Instagram ad is read from Meta once, with its campaign and lead id", async () => {
  setClock(new Date());
  const w = await app("meta-lead-forms", { accessToken: "system-user" }, { pageId: "123456789", told: true });
  const at = (minutes: number) =>
    new Date(clock.getTime() + minutes * 60_000).toISOString().replace(/\.\d{3}Z$/, "+0000");
  const leads = [
    {
      id: "900",
      created_time: at(1),
      ad_id: "5",
      campaign_id: "77",
      campaign_name: "Dental spring",
      platform: "ig",
      is_organic: false,
      field_data: [
        { name: "full_name", values: ["Ann Lee"] },
        { name: "email", values: ["ann@shop.example"] },
        { name: "what_hurts", values: ["a secret"] },
      ],
    },
    // From before connecting, and one with nobody in it.
    { id: "899", created_time: at(-90), field_data: [{ name: "email", values: ["old@shop.example"] }] },
    { id: "901", created_time: at(2), field_data: [{ name: "what_hurts", values: ["all"] }] },
  ];
  const asked: URL[] = [];
  const vendor = (async (input: string | URL) => {
    const u = new URL(String(input));
    asked.push(u);
    const token = u.searchParams.get("access_token");
    if (u.pathname === "/v27.0/123456789") {
      expect(token).toBe("system-user");
      return Response.json({ access_token: "page-token" });
    }
    // The forms and leads are the Page's to give.
    expect(token).toBe("page-token");
    if (u.pathname === "/v27.0/123456789/leadgen_forms")
      return Response.json({ data: [{ id: "44", name: "Free check" }] });
    expect(u.pathname).toBe("/v27.0/44/leads");
    return u.searchParams.get("after")
      ? Response.json({ data: leads.slice(1) })
      : Response.json({ data: leads.slice(0, 1), paging: { cursors: { after: "c1" }, next: "https://next" } });
  }) as unknown as typeof fetch;
  const read = async (minutes: number) => {
    setClock(new Date(clock.getTime() + minutes * 60_000));
    await pullSources({ db: h.t.db, now: () => clock, secretKey: h.secretKey, fetch: vendor });
    await route();
  };
  await read(4);
  await read(10);
  const events = await w.events("Lead Created");
  expect(events).toHaveLength(1);
  const { body, profileId } = (await w.body(events[0].eventId)).copies[0];
  expect(body).toMatchObject({
    properties: { form: "Free check" },
    context: {
      traits: { email: "ann@shop.example", firstName: "Ann", lastName: "Lee" },
      campaign: { source: "instagram", medium: "paid_social", name: "Dental spring", id: "77" },
      arrived: true,
    },
  });
  expect(JSON.stringify(body)).not.toContain("secret");
  const { profile } = (await w.mia.get(`${w.path}/profiles?email=ann@shop.example`)).body;
  expect(profile.id).toBe(profileId);
  expect(profile.identifiers.map((i: any) => `${i.type}:${i.value}`)).toContain("meta_lead_id:900");
  expect(profile.consent).toMatchObject({ marketing: { granted: true } });
  // The second read asks for what is newer than the newest it has.
  const since = asked
    .filter((u) => u.searchParams.has("filtering"))
    .map((u) => JSON.parse(u.searchParams.get("filtering")!)[0].value as number);
  expect(since.at(-1)!).toBeGreaterThan(since[0]!);
});

test("B379 a deal won in GoHighLevel after connecting is one sale, with the ad click it kept for the person", async () => {
  setClock(new Date());
  const w = await app("gohighlevel", { token: "pit-1" }, { locationId: "ve9EPM428h8vShlRW1KT", currency: "usd" });
  const at = (minutes: number) => new Date(clock.getTime() + minutes * 60_000).toISOString();
  const deal = (id: string, won: number, more: object = {}) => ({
    id,
    name: "Roof",
    status: "won",
    monetaryValue: 4800,
    createdAt: at(-3 * 24 * 60),
    lastStatusChangeAt: at(won),
    contactId: "c1",
    contact: { id: "c1", name: "Ann Lee", email: "ann@shop.example" },
    sort: [1, id],
    ...more,
  });
  const deals = [deal("d1", 1), deal("d0", -90)];
  let busy = true;
  const vendor = (async (input: string | URL, init?: RequestInit) => {
    const u = new URL(String(input));
    expect(init?.headers).toMatchObject({ authorization: "Bearer pit-1", version: "v3" });
    // Too busy the first time, so the sale waits for the next read and keeps its click.
    if (u.pathname === "/contacts/c1" && busy) {
      busy = false;
      return Response.json({}, { status: 429 });
    }
    if (u.pathname === "/contacts/c1")
      return Response.json({ contact: { attributionSource: { gclid: "G-9", utmSource: "google" } } });
    expect(u.pathname).toBe("/opportunities/search");
    expect(u.searchParams.get("status")).toBe("won");
    return Response.json({ opportunities: deals });
  }) as unknown as typeof fetch;
  for (const minutes of [2, 10, 60]) {
    setClock(new Date(clock.getTime() + minutes * 60_000));
    await pullSources({ db: h.t.db, now: () => clock, secretKey: h.secretKey, fetch: vendor });
  }
  await route();
  const events = await w.events("Deal Won");
  expect(events).toHaveLength(1);
  expect((await w.body(events[0].eventId)).copies[0].body).toMatchObject({
    properties: { deal_id: "d1", order_id: "d1", value: 4800, currency: "USD" },
    context: { traits: { email: "ann@shop.example" }, clickIds: { gclid: "G-9" }, deal: { gohighlevel_id: "d1" } },
  });
});
