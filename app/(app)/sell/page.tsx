import type { Metadata } from "next";
import { RequirePermission } from "@/components/shell/permission-gate";
import { PosScreen } from "@/features/pos/pos-screen";

export const metadata: Metadata = { title: "Sell" };

export default function SellPage() {
  return (
    <RequirePermission permission="sale.create">
      <PosScreen />
    </RequirePermission>
  );
}
