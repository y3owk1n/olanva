# Connect your site

The console does most of this with you. On a workspace's home page,
**Send to developer** makes a link with the steps below already filled in with
your key and your platform.

## 1. Add the site

Under Sources, add your website and the addresses it runs on. Only pages on
those addresses can send events with its key.

## 2. Forward a path to the collector

The script and the events go through a path on your own domain, `/_e/` by
default. That keeps them first-party, so the visitor's id lasts and blocklists
have nothing to match.

Take the file for your platform from
[`packages/recipes/files`](../packages/recipes/files). There is one each for
Next.js, Vercel, Netlify, Cloudflare Workers, nginx and Caddy. Its
[README](../packages/recipes/files/README.md) says which were run and what each
must keep.

If your platform can't forward a path, a subdomain of your site works too. The
source's page shows the DNS record to add.

Behind Vercel, Netlify or another platform's proxy, set
`OLANVA_TRUSTED_PROXIES=all`, or every visitor appears to share the platform's
address.

## 3. Add the tag

Put this on every page, with your source's write key:

```html
<script>
window.olanva=window.olanva||[];["track","page","identify","group","consent","reset","plugin"].forEach(function(m){olanva[m]=olanva[m]||function(){olanva.push([new Date().toISOString(),m].concat([].slice.call(arguments)))}});
</script>
<script async src="/_e/v1/sdk.js?k=YOUR_WRITE_KEY"></script>
```

That counts each page a visitor opens, in a single page app too, where a new path is a new
page. If your site calls `olanva.page()` for a page, that call is used instead. To send
every page yourself, add `data-pages="off"` to the second script.

## 4. Track what matters

```js
olanva.identify("user-1", { email: "ada@example.com" });
olanva.track("Order Completed", { order_id: "1001", value: 70, currency: "USD" });
```

When someone signs out, call `olanva.reset()`. What comes after counts as someone new, so two
people on one computer are never taken for one. Signing in again joins their visits.

Always send `currency` with an amount, as what the customer was charged in. Ad
tools such as Meta refuse a sale without one. Where a site can't, an owner says
what it charges in under Settings, Money.

To see profit by the order and not by one share for all, send what the goods cost too, as
`cost` on the order or on each of its `products`, in the same currency.

Use the standard names, such as `Product Added` and `Order Completed`. Each tool
then gets its own version of them with nothing to map. Clicks and page visits
don't need code. A marketer picks them on the page under Tracking.

### Bookings and forms

If your site has a Calendly or Cal.com calendar, or a Typeform, Tally or HubSpot form,
connect it under **Sources**. Each booking or form sent then counts as a lead, or as any
event you pick, with the campaign that brought it. There is nothing to add to the site.

It has to be on your page, by the tool's own embed code. Tally and HubSpot say who sent it.
Calendly, Cal.com and Typeform don't, so connect **Calendly, who booked** (or the same for the
other two) as well. The two are one lead, and it hears of bookings from a shared link too.

**WordPress.** Connect **WordPress forms** for Contact Form 7, Gravity Forms, WPForms and
Elementor. A form counts once your site says it was sent.

### Leads that never come to the site

Connect **Google Ads lead forms** or **Meta lead forms** for the form inside an ad, and **CallRail**
for calls. Each comes with the campaign that brought it, and later wins go back to the ad tool.

### Any other app

If it can send a webhook, or works with Zapier, Make or n8n, connect **Any app that sends webhooks**
and paste the address it gives you into the app. Olanva finds the email, phone, amount, order number
and campaign by what the fields are called, and keeps nothing else. Look under **Events** after a
test. If something wasn't found, say where it is in the source's settings, such as `customer.email`.
Anyone with the address can add events, so share it with that app only.

### WhatsApp

Connect WhatsApp under **Sources**. Each WhatsApp link on your site then ends the first
message with a short code, such as `(Ref K7P2Q)`. When someone writes, open **Leads**,
choose **Add from a chat** and type the code. The lead gets the campaign that brought
them, and your ad tools are told of it.

**By itself.** If your number is on the WhatsApp Business Platform (the API), connect
**WhatsApp Business** too. A message with a code is then added by itself. So is one from
an ad that opens WhatsApp, which never touches your site, with its campaign when Meta's ad
costs are connected. Meta has to reach your collector over public HTTPS. To tell Meta how
those chats went, add **WhatsApp ad results** under Destinations.

What people write isn't kept.

WhatsApp's own short links (`wa.me/message/...`) can't carry a code, so use a link with
your number, such as `https://wa.me/60123456789`.

### Orders from a shop or a payment page

With **Shopify** or **Stripe** connected under Sources, the tag sends the visitor's id along: on
the Shopify cart, where buyers don't see it, and on Stripe Payment Links. The order is then credited
to the visit that made it, even when the buyer never left an email on your site. It waits for the visitor's
yes like everything else.

If your server makes the Stripe checkout, pass the id yourself:

```js
const { anonymousId } = olanva.fromRequest(req);
await stripe.checkout.sessions.create({
  client_reference_id: anonymousId,
  // For a subscription, so each invoice has it too:
  subscription_data: { metadata: { olanva_id: anonymousId } },
  // ...
});
```

For anything else, `olanva.visitorId()` gives the id on the page, or nothing while the visitor hasn't
allowed one.

### How they heard about you

Connect **How did you hear about us?** under **Sources**, and a small card asks each buyer
once, right after they buy. Performance then shows what they said beside what their clicks
say. If your site doesn't track the order on the page, give the address of your thank you
page. The question, the answers, the colour, the corner
and light or dark are yours to change.

**In your own design.** Your developer can draw it instead, and our card stays away:

```js
olanva.plugin("how-heard", (heard) => {
  heard.onAsk(() => {
    // Show heard.question and heard.answers your way, then:
    // heard.answer("A podcast") or heard.close()
  });
});
```

It still asks at the right moment, once for each browser, and ties the answer to the order.
To place the question on a page yourself, use `heard.answers` and `heard.answer()` there and
check `heard.done` first. Set **Shown as** to your own design, so our card never shows while
yours is being made.

If `olanva.plugin` isn't there, your tag is from before it. Copy the tag again from
**Sources**.

### Short links

**Campaign links, Make it short** gives a link such as `shop.example/_e/l/k7mqx2p`. It
goes through the path you forwarded in step 2, so there is nothing more to set up.
Your server has to pass the redirect back and not follow it, as every recipe here does.

### Sales made off the site

A marketer brings these in under **Offline sales**. A till or a phone system can
send them itself, from a server. Say where the sale happened, and when.

```js
olanva.track(
  "Order Completed",
  { order_id: "S-1001", value: 84, currency: "USD" },
  // offline is store, phone or other.
  { userId: "user-1", timestamp: "2026-12-01T10:00:00Z", context: { offline: "store", traits: { email: "ada@example.com" } } },
);
```

An email, a phone number or a password in a page's address is hidden before Olanva keeps
it or passes it on. An ad tool whose own script is on the page can still read the address by
itself, so it is better to keep them out of links.

## 5. Connect consent

Events wait on the page until the visitor answers. Under **Consent**, choose the
banner you use.

**No banner yet?** Connect **Consent banner** under **Sources**, choose **Use this banner** and
publish. It asks about each choice you have under Consent, in your words and colour. A small
button in the corner lets people change their mind, or a link of yours to `#cookie-choices`.

It holds back what goes through Olanva. Mark any other script on your site, and it waits for the
same answer:

```html
<script type="text/plain" data-olanva-needs="marketing" src="https://chat.example/widget.js"></script>
```

It isn't a certified consent platform. If your site shows Google's ads to people in Europe, you
need one of those. Which words the law asks for depends on where your visitors are.

**In your own design.** Your developer can draw it instead, and ours stays away:

```js
olanva.plugin("consent-banner", (consent) => {
  consent.onAsk(() => {
    // Show consent.choices your way, then:
    // consent.choose(["analytics"]) or consent.choose([])
  });
});
```

**A banner that isn't listed.** Call this with the purposes the visitor allowed:

```js
olanva.consent(["analytics", "marketing"]);
```

Call it **on every page**: as the visitor answers, and again from the answer your
banner remembers on each page after that. Events wait until it is called, so a
page that never does looks as if it sends nothing.

## Several sites

A shop, its landing pages and a second brand site can share one workspace. Add each address
to the website under Sources, put the same tag on each, and forward `/_e/` on each. Performance
then compares them, and an ad that opens one gets the credit for a sale on another.

- **Subdomains**, such as `lp.shop.example` and `shop.example`, know a visitor as one by
  themselves, as long as both are listed.
- **Another domain** gets the visitor through the link. Clicking an ordinary link from one
  of your sites to another is enough. A button that opens the page with JavaScript, or a form
  that posts there, isn't followed.
- Don't set `Referrer-Policy: no-referrer` on them. The next site checks where a visitor
  came from before it takes their id.
- Each site asks for consent as usual. Without a yes on both, nothing is carried over.

Every site's script lists the addresses of the others.

### Landing pages

Under **Landing pages** a marketer adds a page made with any tool. It says what the page
still needs, checks it, and then shows who it brought, what they went on to do and what its
ads cost. If a page builder can't forward `/_e/`, give the website a subdomain to collect on
under Sources. The other sites keep the tag they have.

## Events from your server

Add a server source. You get a write key and a secret, shown once.

```sh
curl -u "$WRITE_KEY:$SECRET" https://collector.shop.example/v1/batch \
  -H "content-type: application/json" \
  -d '{"batch":[{
    "type": "track",
    "event": "Order Completed",
    "dedupKey": "1001",
    "userId": "user-1",
    "properties": { "order_id": "1001", "value": 70, "currency": "USD" },
    "context": {
      "ip": "203.0.113.7",
      "userAgent": "Mozilla/5.0 ...",
      "page": { "url": "https://shop.example/thanks" },
      "consent": { "purposes": ["analytics", "marketing"] }
    }
  }]}'
```

- **`dedupKey`** makes your server's copy and the page's count once. Give the page
  the same one: `olanva.track("Order Completed", {...}, { dedupKey: "1001" })`.
- **`ip`** and **`userAgent`** are the visitor's, from the request that caused the
  event, not your server's. Ad tools match people by them.
- **`userId`**, or an email under `context.traits`, ties it to the visitor when it is
  the one the site gives `olanva.identify`.

An event with no consent of its own uses what the person last chose. With
neither, only tools that need no consent get it.

The format is Segment's, and the collector answers on Segment's paths.

### In JavaScript

There is a library for Node, Bun, Deno and Cloudflare Workers. It reads the visitor's id, consent and
click ids from the request, so a server event joins the visit that caused it. Your Olanva gives out the one
that goes with it:

```sh
curl -fsSL https://olanva.shop.example/server.tgz -o olanva-server.tgz
npm install ./olanva-server.tgz
```

Keep the file with your code, and get it again when you want a newer one.

```js
import { createOlanva } from "@olanva/server";

const olanva = createOlanva({
  endpoint: "https://collector.shop.example",
  writeKey: process.env.OLANVA_WRITE_KEY,
  secret: process.env.OLANVA_SECRET,
  // The part after /w/ in the console's address. dedupKey needs it.
  workspaceId: "...",
});

// req is the visitor's request, from Express, Next.js, Hono and the like.
olanva
  .fromRequest(req)
  .track("Order Completed", { order_id: "1001", value: 70, currency: "USD" }, { dedupKey: "1001", userId: "user-1" });
await olanva.flush();
```

It sends in batches by itself. `flush` sends what is left, before a serverless function ends. Each request has 10 seconds, or
as many milliseconds as `timeout` says, and is tried again up to `maxRetries` times, which is 5.

## Check it

The checklist on the home page ticks each step when real traffic proves it. The
same list is in the terminal as [`olanva doctor`](cli.md).
