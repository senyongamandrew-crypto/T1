import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Hax — shop ledger",
    short_name: "Hax",
    description:
      "Sales, stock, kukopa credit and MTN MoMo / Airtel Money — works with no network.",
    id: "/home",
    start_url: "/home",
    scope: "/",
    display: "standalone",
    display_override: ["standalone", "minimal-ui"],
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
      { name: "Kukopa", short_name: "Ledgers", url: "/ledgers", description: "Customer credit ledger" },
    ],
  };
}
