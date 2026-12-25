import type { Metadata, Viewport } from "next";
import "@fontsource-variable/inter";
import "./globals.css";
import { AppProviders } from "@/components/providers/app-providers";
import { withBasePath } from "@/lib/base-path";

export const metadata: Metadata = {
  title: {
    default: "Hax — the shop ledger for Ugandan shops",
    template: "%s · Hax",
  },
  description:
    "Hax keeps a Ugandan shop's books: sales, stock, ebanja credit and mobile money — offline first, so the counter never stops.",
  applicationName: "Hax",
  manifest: withBasePath("/manifest.webmanifest"),
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "Hax",
  },
  formatDetection: { telephone: false },
  icons: {
    icon: [
      { url: withBasePath("/icon.svg"), type: "image/svg+xml" },
      { url: withBasePath("/favicon-32.png"), sizes: "32x32", type: "image/png" },
    ],
    apple: [{ url: withBasePath("/apple-touch-icon.png"), sizes: "180x180" }],
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 5,
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#F8F9FA" },
    { media: "(prefers-color-scheme: dark)", color: "#0B1620" },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className="min-h-dvh">
        <AppProviders>{children}</AppProviders>
      </body>
    </html>
  );
}
