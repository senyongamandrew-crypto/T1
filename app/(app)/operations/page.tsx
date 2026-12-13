import type { Metadata } from "next";
import { RequirePermission } from "@/components/shell/permission-gate";
import { OperationsScreen } from "@/features/operations/operations-screen";

export const metadata: Metadata = { title: "Operations" };

/**
 * The bench and the float. Both panels decide for themselves whether this shop
 * runs them, so the route can stay open: a goods-only shop that lands here (an
 * old link, a bookmark) gets an explanation and a link to Settings, not a 404.
 */
export default function OperationsPage() {
  return (
    <RequirePermission permission="sale.create">
      <OperationsScreen />
    </RequirePermission>
  );
}
