import type { Metadata } from "next";
import { RequirePermission } from "@/components/shell/permission-gate";
import { DashboardScreen } from "@/features/dashboard/dashboard-screen";

export const metadata: Metadata = { title: "Home" };

export default function HomePage() {
  return (
    <RequirePermission permission="report.view">
      <DashboardScreen />
    </RequirePermission>
  );
}
