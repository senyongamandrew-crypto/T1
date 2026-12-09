import { Suspense } from "react";
import type { Metadata } from "next";
import { Loader2 } from "lucide-react";
import { PayRoute } from "@/features/pos/pay-route";

/**
 * The buyer's escrow page: `/pay?b=<businessId>&o=<orderRef>`.
 *
 * A query-param route rather than `/pay/<business>/<order>` because the app is
 * statically exported for the Android build, and a dynamic segment cannot be
 * exported without inventing values at build time. The tenant scope is enforced
 * by the page itself — it looks the order up by `order_ref` *and* business id, so
 * one shop's link can never resolve another shop's escrow.
 */
export const metadata: Metadata = {
  title: "Order",
  robots: { index: false, follow: false },
};

export default function PayPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-dvh items-center justify-center bg-background">
          <Loader2 className="size-5 animate-spin text-muted-foreground" />
        </div>
      }
    >
      <PayRoute />
    </Suspense>
  );
}
