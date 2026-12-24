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
 *
 * `HAX_BASE_PATH=/T1` puts the app under a sub-path instead of the domain root,
 * which is what a GitHub Pages project site (`user.github.io/T1/`) requires.
 * Next rewrites its own links and asset URLs; the paths Next cannot see — the
 * manifest, the icons, the service worker and printed receipt links — read the
 * same value through `lib/base-path.ts`.
 */
const staticExport = process.env.HAX_STATIC === "1";
const basePath = (process.env.HAX_BASE_PATH ?? "").replace(/\/+$/, "");

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // The dev server is reached through a preview proxy on another origin, so HMR
  // and `/_next/*` are cross-origin requests. Declaring the proxy host keeps the
  // preview working and silences Next's cross-origin warning; production is
  // unaffected.
  allowedDevOrigins: ["*.e2b.app"],
  poweredByHeader: false,
  ...(basePath ? { basePath } : {}),
  // Exposed to the browser bundle so client code can prefix its own absolute
  // paths (service worker scope, receipt links) without asking `location`.
  env: { NEXT_PUBLIC_BASE_PATH: basePath },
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
