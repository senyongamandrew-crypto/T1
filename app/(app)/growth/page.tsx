import type { Metadata } from "next";
import { RequirePermission } from "@/components/shell/permission-gate";
import { GrowthScreen } from "@/features/growth/growth-screen";

export const metadata: Metadata = { title: "Growth" };

export default function GrowthPage() {
  return (
    <RequirePermission permission="tax.view">
      <GrowthScreen />
    </RequirePermission>
  );
}
