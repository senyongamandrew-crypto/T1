import type { Metadata } from "next";
import { LedgersScreen } from "@/features/ledgers/ledgers-screen";

export const metadata: Metadata = { title: "Ledgers" };

export default function LedgersPage() {
  return <LedgersScreen />;
}
