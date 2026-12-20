import type { NextConfig } from "next";

// Next.js proxies external rewrites and keeps the request headers.
const config: NextConfig = {
  async rewrites() {
    return [{ source: "/_e/:path*", destination: "https://collector.internal/:path*" }];
  },
};

export default config;
