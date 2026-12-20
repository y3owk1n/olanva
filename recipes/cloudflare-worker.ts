// Route this Worker on shop.example/_e/* and set COLLECTOR_URL. The collector
// must have a public address, Workers cannot fetch private IPs.
export default {
  async fetch(req: Request, env: { COLLECTOR_URL: string }): Promise<Response> {
    const url = new URL(req.url);
    const target = new URL(url.pathname.replace(/^\/_e/, "") + url.search, env.COLLECTOR_URL);
    const headers = new Headers(req.headers);
    headers.delete("host");
    // Cloudflare's documented client IP header. It also appends X-Forwarded-For.
    headers.set("x-forwarded-for", req.headers.get("cf-connecting-ip") ?? "");
    headers.set("x-forwarded-host", url.host);
    headers.set("x-forwarded-proto", url.protocol.slice(0, -1));
    return fetch(target, { method: req.method, headers, body: req.body, redirect: "manual" });
  },
};
