import type { NextConfig } from "next";

/**
 * Two builds, one codebase.
 *
 *   · **Web** (default) — the PWA the shops install from a URL: server rendering,
 *     the service worker, the security headers.
 *   · **Static** (`HAX_STATIC=1`) — the same PWA exported to plain files, for a
 *     host with no Node server (GitHub Pages, Netlify drop, S3, a shop's own
 *     cPanel). Same routes, same service worker, same install prompt.
 *
 * The differences are the ones a static host cannot provide: no image optimiser
 * (there is no server to resize anything), no response headers, and
 * `trailingSlash` so every screen is a directory with an `index.html` — which is
 * what static hosts serve for a clean URL.
 */
const staticExport = process.env.HAX_STATIC === "1";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // Low-bandwidth mandate: ship smaller HTML, no source maps in prod.
  productionBrowserSourceMaps: false,
  compress: true,
  images: staticExport ? { unoptimized: true } : { formats: ["image/webp"] },
  ...(staticExport ? { output: "export" as const, trailingSlash: true } : {}),
  // PWA/offline shell: allow the service worker to control the whole origin.
  // (A static export has no server to attach headers to, which is why these are
  // server-build only.)
  ...(staticExport
    ? {}
    : {
        async headers() {
          return [
            {
              source: "/sw.js",
              headers: [
                { key: "Cache-Control", value: "public, max-age=0, must-revalidate" },
                { key: "Service-Worker-Allowed", value: "/" },
              ],
            },
            {
              source: "/:path*",
              headers: [
                { key: "X-Content-Type-Options", value: "nosniff" },
                { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
              ],
            },
          ];
        },
      }),
};

export default nextConfig;
