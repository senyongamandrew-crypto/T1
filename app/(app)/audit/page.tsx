import type { Metadata } from "next";
import { RequirePermission } from "@/components/shell/permission-gate";
import { AuditScreen } from "@/features/audit/audit-screen";

export const metadata: Metadata = { title: "Audit trail" };

/**
 * The audit trail, behind `audit.view` — managers and auditors read it, cashiers
 * and stock clerks do not (they are the ones it is about).
 */
export default function AuditPage() {
  return (
    <RequirePermission permission="audit.view">
      <AuditScreen />
    </RequirePermission>
  );
}
