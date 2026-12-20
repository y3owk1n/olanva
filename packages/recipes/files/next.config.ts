import type { NextConfig } from "next";

// Next.js proxies external rewrites and keeps the request headers.
// It passes on the X-Forwarded-For it got but adds none of its own, so the
// visitor IP arrives only when a load balancer or host in front sets it.
const config: NextConfig = {
  async rewrites() {
    return [{ source: "/_e/:path*", destination: "https://collector.internal/:path*" }];
  },
};

export default config;
