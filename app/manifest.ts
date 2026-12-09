import type { MetadataRoute } from "next";

/**
 * The install manifest — the difference between "a website" and "an app on the
 * home screen".
 *
 * Static on purpose: the same file must exist in a server deployment and in the
 * optional static export (`HAX_STATIC=1`), where a request-time route cannot be
 * prerendered.
 */
export const dynamic = "force-static";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Hax — shop ledger",
    short_name: "Hax",
    description:
      "Sales, stock, ebanja credit and MTN MoMo / Airtel Money — works with no network.",
    id: "/home",
    start_url: "/home",
    scope: "/",
    display: "standalone",
    display_override: ["standalone", "minimal-ui"],
    // There is no store listing: Hax *is* the web app. Saying so stops browsers
    // from offering a related native app that does not exist.
    prefer_related_applications: false,
    // Reuse the window already open instead of stacking duplicates when the shop
    // taps a shortcut with Hax already running.
    launch_handler: { client_mode: "navigate-existing" },
    orientation: "portrait",
    background_color: "#FBFAF7",
    theme_color: "#0E1317",
    lang: "en-UG",
    dir: "ltr",
    categories: ["business", "finance", "productivity"],
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
      { src: "/icon.svg", sizes: "any", type: "image/svg+xml" },
    ],
    shortcuts: [
      { name: "New sale", short_name: "Sell", url: "/sell", description: "Open the till" },
      { name: "Stock", short_name: "Stock", url: "/stock", description: "Check stock levels" },
      { name: "Ebanja", short_name: "Ledgers", url: "/ledgers", description: "Customer credit ledger" },
    ],
  };
}
