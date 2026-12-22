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
`FW_TRUSTED_PROXIES=all`, or every visitor appears to share the platform's
address.

## 3. Add the tag

Put this on every page, with your source's write key:

```html
<script>
window.fluxwren=window.fluxwren||[];["track","page","identify","group","consent"].forEach(function(m){fluxwren[m]=fluxwren[m]||function(){fluxwren.push([new Date().toISOString(),m].concat([].slice.call(arguments)))}});
</script>
<script async src="/_e/v1/sdk.js?k=YOUR_WRITE_KEY"></script>
```

## 4. Track what matters

```js
fluxwren.identify("user-1", { email: "ada@example.com" });
fluxwren.track("Order Completed", { order_id: "1001", value: 70, currency: "USD" });
```

Always send `currency` with an amount, as what the customer was charged in. Ad
tools such as Meta refuse a sale without one. Where a site can't, an owner says
what it charges in under Settings, Money.

Use the standard names, such as `Product Added` and `Order Completed`. Each tool
then gets its own version of them with nothing to map. Clicks and page visits
don't need code. A marketer picks them on the page under Tracking.

### Sales made off the site

A marketer brings these in under **Offline sales**. A till or a phone system can
send them itself, from a server. Say where the sale happened, and when.

```js
fluxwren.track(
  "Order Completed",
  { order_id: "S-1001", value: 84, currency: "USD" },
  // offline is store, phone or other.
  { userId: "user-1", timestamp: "2026-12-01T10:00:00Z", context: { offline: "store", traits: { email: "ada@example.com" } } },
);
```

## 5. Connect consent

Events wait on the page until the visitor answers. Under Consent, choose the
banner you use. If yours isn't listed, call this with the purposes the visitor
allowed:

```js
fluxwren.consent(["analytics", "marketing"]);
```

Call it **on every page**: as the visitor answers, and again from the answer your
banner remembers on each page after that. Events wait until it is called, so a
page that never does looks as if it sends nothing.

## Events from your server

Add a server source. You get a write key and a secret, shown once.

```sh
curl -u "$WRITE_KEY:$SECRET" https://collector.shop.example/v1/batch \
  -H "content-type: application/json" \
  -d '{"batch":[{
    "type": "track",
    "event": "Order Completed",
    "messageId": "order-1001",
    "userId": "user-1",
    "properties": { "order_id": "1001", "value": 70, "currency": "USD" },
    "context": { "consent": { "purposes": ["analytics", "marketing"] } }
  }]}'
```

An event with no consent of its own uses what the person last chose. With
neither, only tools that need no consent get it.

The format is Segment's, and the collector answers on Segment's paths.

`packages/server` is a TypeScript SDK that reads the visitor's id, consent and
click ids from the request, so a server event joins the visit that caused it. It
isn't on npm yet.

## Check it

The checklist on the home page ticks each step when real traffic proves it. The
same list is in the terminal as [`fluxwren doctor`](cli.md).
