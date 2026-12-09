"use client";

/**
 * Reads the buyer's order out of the URL and hands it to `PayOrder`.
 *
 * Two sources, in order: the query string (`?b=` and `?o=`, what the shop
 * shares), then the device's own shop as a fallback for a link that arrived
 * without a business id. `useSearchParams` is why the page wraps this in
 * `<Suspense>` — the rest of the app is prerendered, and this one screen must
 * not be.
 */
import { useSearchParams } from "next/navigation";
import { useSession } from "@/components/providers/session-provider";
import { PayOrder } from "./pay-order";

export function PayRoute() {
  const params = useSearchParams();
  const { business } = useSession();
  const orderRef = params.get("o") ?? params.get("order") ?? "";
  const businessId = params.get("b") ?? business?.id ?? "";

  return <PayOrder businessId={businessId} orderRef={orderRef} />;
}
