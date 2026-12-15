import type { NextConfig } from "next";

// The privacy and accessibility pages promise players a way to reach us. A production deploy without
// that address would publish a placeholder, so it stops here; previews, CI, and local runs fall back
// to one (src/lib/site.ts).
if (process.env.VERCEL_ENV === "production" && !process.env.NEXT_PUBLIC_CONTACT_EMAIL) {
  throw new Error("Set NEXT_PUBLIC_CONTACT_EMAIL in the Vercel project's Production environment, then redeploy.");
}

const securityHeaders = [
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'" },
];

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  poweredByHeader: false,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
