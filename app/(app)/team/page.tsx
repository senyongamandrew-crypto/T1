import type { Metadata } from "next";
import { RequirePermission } from "@/components/shell/permission-gate";
import { TeamScreen } from "@/features/team/team-screen";

export const metadata: Metadata = { title: "Team & access" };

/**
 * Staff and their access.
 *
 * Behind `staff.manage`, not `settings.manage`: an owner may hand the shop-floor
 * people to a manager one day without also handing over the TIN and the plan.
 */
export default function TeamPage() {
  return (
    <RequirePermission permission="staff.manage">
      <TeamScreen />
    </RequirePermission>
  );
}
