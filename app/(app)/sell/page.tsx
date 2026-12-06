import type { Metadata } from "next";
import { PosScreen } from "@/features/pos/pos-screen";

export const metadata: Metadata = { title: "Sell" };

export default function SellPage() {
  return <PosScreen />;
}
