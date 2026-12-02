import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // The floating Next badge in the corner. It only ever appears in
  // development, but the dashboard is shown to providers during setup and a
  // framework logo sitting on their screen is noise they cannot explain.
  devIndicators: false,
  // next/image is not used anywhere. A wildcard here would leave /_next/image
  // fetching and resizing any https address on the internet at our expense,
  // for anyone who asks, so no remote host is allowed.
  images: {
    remotePatterns: [],
  },
  // The product page used to live at /prestataire, then at /beautyprest, back
  // when the landing page belonged to the studio that builds it. The studio
  // has its own site now, so the product is the root — and the two old
  // addresses stay answerable, because they are in Google's index and in
  // messages already sent.
  async redirects() {
    return [
      { source: "/prestataire", destination: "/", permanent: true },
      { source: "/beautyprest", destination: "/", permanent: true },
    ];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
          },
          // Once a browser has seen the site over https, it refuses plain http
          // for two years: no downgrade on a café's Wi-Fi. Ignored over http,
          // so local development is unaffected.
          {
            key: "Strict-Transport-Security",
            value: "max-age=63072000; includeSubDomains",
          },
          // The directives that cost nothing to the pages: no embedding by
          // other sites, no <base> rewriting every relative link, no plugins.
          // Script sources are left open because Next inlines its own.
          {
            key: "Content-Security-Policy",
            value: "frame-ancestors 'self'; base-uri 'self'; object-src 'none'",
          },
          { key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" },
          { key: "X-DNS-Prefetch-Control", value: "off" },
        ],
      },
      {
        // Payment proofs are private: never cache them in shared caches.
        source: "/api/proofs/:path*",
        headers: [
          { key: "Cache-Control", value: "private, no-store, max-age=0" },
        ],
      },
    ];
  },
};

export default nextConfig;
