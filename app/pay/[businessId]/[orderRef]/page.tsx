import type { Metadata } from "next";
import { PayOrder } from "@/features/pos/pay-order";

/**
 * The buyer's escrow page behind `EscrowShareDialog`'s link:
 *   /pay/<businessId>/<orderRef>
 *
 * Scoped by business id so one shop's order link can never resolve against
 * another shop's escrow, and rendered outside the app shell — the buyer sees the
 * order, not the merchant's navigation.
 */
export const metadata: Metadata = {
  title: "Order",
  robots: { index: false, follow: false },
};

export default async function PayPage({
  params,
}: {
  params: Promise<{ businessId: string; orderRef: string }>;
}) {
  const { businessId, orderRef } = await params;
  return <PayOrder businessId={businessId} orderRef={orderRef} />;
}
