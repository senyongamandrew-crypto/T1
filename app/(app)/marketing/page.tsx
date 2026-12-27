import type { Metadata } from "next";
import { RequirePermission } from "@/components/shell/permission-gate";
import { MarketingScreen } from "@/features/marketing/marketing-screen";

export const metadata: Metadata = { title: "CRM & Marketing" };

/**
 * CRM & Marketing.
 *
 * Behind `marketing.manage`, which only an owner and a manager hold — a cashier
 * can spend a reward code at the till without reading the customer list. The plan
 * gate is separate and lives on the screen, so a Starter shop that types this
 * address gets an upgrade card rather than a permission denial.
 */
export default function MarketingPage() {
  return (
    <RequirePermission permission="marketing.manage">
      <MarketingScreen />
    </RequirePermission>
  );
}
