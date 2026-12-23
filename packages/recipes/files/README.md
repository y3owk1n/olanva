# Own-origin proxy recipes

The browser loads the SDK from and posts events to a path on your own site,
`/_e/` by default (D4). Your site forwards that path to the collector with
the prefix removed, so `https://shop.example/_e/v1/batch` reaches
`<collector>/v1/batch`.

Every recipe must:

- keep the `Origin` header (a browser source checks it, B3)
- keep the `Sec-Fetch-Site` header (the setup checklist reads it to see that
  the page posted to its own origin, B170). Browsers send it only to https
  sites and localhost, so a plain http site never ticks that item
- pass the client IP in `X-Forwarded-For` and your host in `X-Forwarded-Host`
  (Next.js cannot add the IP itself, see below)
- pass `Set-Cookie` back unchanged (the identity cookie, step 4)
- not cache `/_e/v1/*` POST responses
- pass a redirect back as it is and not follow it (short links are `/_e/l/...`, B325)

Then add the tag to every page, with your source's write key:

```html
<script>
window.olanva=window.olanva||[];["track","page","identify","group","consent"].forEach(function(m){olanva[m]=olanva[m]||function(){olanva.push([new Date().toISOString(),m].concat([].slice.call(arguments)))}});
</script>
<script async src="/_e/v1/sdk.js?k=YOUR_WRITE_KEY"></script>
```

Replace `https://collector.internal` in each recipe with your collector's URL.

| Platform               | File                   | Checked                                                |
| ---------------------- | ---------------------- | ------------------------------------------------------ |
| nginx                  | `nginx.conf`           | run against the collector, Origin kept                 |
| Caddy                  | `Caddyfile`            | run against the collector, Origin kept                 |
| Next.js                | `next.config.ts`       | run with `next dev` 16.5, Origin kept, see the IP note |
| Vercel (any framework) | `vercel.json`          | syntax per Vercel docs, not run                        |
| Netlify                | `_redirects`           | syntax per Netlify docs, not run                       |
| Cloudflare Workers     | `cloudflare-worker.ts` | per Workers docs, not run                              |

Next.js passes on the `X-Forwarded-For` it receives and adds no address of
its own (16.5 source). Behind a load balancer, Vercel or another host that
sets the header, the visitor IP arrives. A Next.js server that faces the
internet directly sends its own address as every visitor's, so put nginx or
Caddy in front and proxy `/_e/` there with their recipe.

Vercel sends `x-forwarded-for` and `x-forwarded-host` itself and caches
external rewrites by the upstream `cache-control`, which the collector sets to
`no-store` on event posts. Netlify does not document which client IP header
it sends.
