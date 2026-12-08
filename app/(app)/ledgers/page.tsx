import type { Metadata } from "next";
import { RequirePermission } from "@/components/shell/permission-gate";
import { LedgersScreen } from "@/features/ledgers/ledgers-screen";

export const metadata: Metadata = { title: "Ledgers" };

export default function LedgersPage() {
  return (
    <RequirePermission permission="credit.view">
      <LedgersScreen />
    </RequirePermission>
  );
}
