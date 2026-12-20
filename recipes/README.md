# Own-origin proxy recipes

The browser loads the SDK from and posts events to a path on your own site,
`/_e/` by default (D4). Your site forwards that path to the collector with
the prefix removed, so `https://shop.example/_e/v1/batch` reaches
`<collector>/v1/batch`.

Every recipe must:

- keep the `Origin` header (a browser source checks it, B3)
- pass the client IP in `X-Forwarded-For` and your host in `X-Forwarded-Host`
- pass `Set-Cookie` back unchanged (the identity cookie, step 4)
- not cache `/_e/v1/*` POST responses

Then add the tag to every page, with your source's write key:

```html
<script>
window.fluxwren=window.fluxwren||[];["track","page","identify","group"].forEach(function(m){fluxwren[m]=fluxwren[m]||function(){fluxwren.push([new Date().toISOString(),m].concat([].slice.call(arguments)))}});
</script>
<script async src="/_e/v1/sdk.js?k=YOUR_WRITE_KEY"></script>
```

Replace `https://collector.internal` in each recipe with your collector's URL.

| Platform | File |
| --- | --- |
| nginx | `nginx.conf` |
| Caddy | `Caddyfile` |
| Next.js | `next.config.ts` |
| Vercel (any framework) | `vercel.json` |
| Netlify | `_redirects` |
| Cloudflare Workers | `cloudflare-worker.ts` |
