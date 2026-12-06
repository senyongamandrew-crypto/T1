import type { Metadata } from "next";
import { StockPreview } from "@/features/inventory/stock-preview";

export const metadata: Metadata = { title: "Stock" };

export default function StockPage() {
  return <StockPreview />;
}
