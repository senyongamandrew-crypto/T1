import type { Metadata } from "next";
import { GrowthScreen } from "@/features/growth/growth-screen";

export const metadata: Metadata = { title: "Growth" };

export default function GrowthPage() {
  return <GrowthScreen />;
}
