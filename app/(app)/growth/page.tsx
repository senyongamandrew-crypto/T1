import type { Metadata } from "next";
import { GrowthPreview } from "@/features/growth/growth-preview";

export const metadata: Metadata = { title: "Growth" };

export default function GrowthPage() {
  return <GrowthPreview />;
}
