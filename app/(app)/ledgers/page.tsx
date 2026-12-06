import type { Metadata } from "next";
import { LedgersPreview } from "@/features/ledgers/ledgers-preview";

export const metadata: Metadata = { title: "Ledgers" };

export default function LedgersPage() {
  return <LedgersPreview />;
}
