import { Suspense } from "react";
import type { Metadata } from "next";
import { Loader2 } from "lucide-react";
import { PublicMenuScreen } from "@/features/marketing/public-menu-screen";

/**
 * The public menu — the one screen in Hax with no session behind it.
 *
 * `/m` rather than `/m/<slug>` because the app ships as static files: a path
 * segment per shop would need one HTML file per shop at build time, and shops are
 * created after the build. The slug travels in the query string, the station in
 * `s`, and the QR on the table carries both.
 *
 * `noindex` because a menu is for the person in the seat, not for a search engine
 * that would happily cache last week's prices.
 */
export const metadata: Metadata = {
  title: "Menu",
  robots: { index: false, follow: false },
};

export default function PublicMenuPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-dvh items-center justify-center">
          <Loader2 className="size-5 animate-spin text-muted-foreground" aria-hidden />
        </div>
      }
    >
      <PublicMenuScreen />
    </Suspense>
  );
}
