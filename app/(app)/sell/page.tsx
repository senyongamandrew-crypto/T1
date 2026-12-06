import type { Metadata } from "next";
import { SellPreview } from "@/features/pos/sell-preview";

export const metadata: Metadata = { title: "Sell" };

export default function SellPage() {
  return <SellPreview />;
}
