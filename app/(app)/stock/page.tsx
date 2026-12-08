import type { Metadata } from "next";
import { RequirePermission } from "@/components/shell/permission-gate";
import { StockScreen } from "@/features/inventory/stock-screen";

export const metadata: Metadata = { title: "Stock" };

export default function StockPage() {
  return (
    <RequirePermission permission="stock.view">
      <StockScreen />
    </RequirePermission>
  );
}
