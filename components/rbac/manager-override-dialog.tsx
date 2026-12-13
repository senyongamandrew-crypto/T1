"use client";

/**
 * "Ask a manager" — the override prompt.
 *
 * A cashier who hits a limit gets this dialog, not a dead button and not an admin
 * screen: the phone is handed to whoever is senior, that person types *their own*
 * PIN, and the app works out who they are. The approval is written to the audit
 * trail with both names — who asked, who allowed it, for what, and when.
 *
 * The dialog is deliberately dumb about the action itself: the caller already
 * decided that approval is required (`discountDecision`, `can(…)`), and the
 * server-side check happens again when the action is written.
 */
import * as React from "react";
import { ShieldQuestion } from "lucide-react";
import { useI18n } from "@/lib/i18n/provider";
import { useSession } from "@/components/providers/session-provider";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { PinPad } from "./pin-pad";
import type { Permission } from "@/lib/domain";
import type { Approval } from "@/lib/db/staff";

export function ManagerOverrideDialog({
  open,
  onOpenChange,
  permission,
  title,
  detail,
  reason,
  onApproved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** What the cashier is trying to do — recorded on the approval. */
  permission: Permission;
  title: string;
  /** One line the manager reads before deciding: "Discount UGX 12,000 on 45,000". */
  detail?: string;
  reason?: string | null;
  onApproved: (approval: Approval) => void | Promise<void>;
}) {
  const { t } = useI18n();
  const { approveWithManagerPin, staff } = useSession();
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (open) setError(null);
  }, [open]);

  async function submit(pin: string) {
    setBusy(true);
    setError(null);
    try {
      const approval = await approveWithManagerPin(permission, pin, { reason: reason ?? detail ?? null });
      if (!approval) {
        setError(t("override.wrongPin"));
        return;
      }
      await onApproved(approval);
      onOpenChange(false);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ShieldQuestion className="size-4" />
            {t("override.title")}
          </DialogTitle>
          <DialogDescription>
            {staff ? t("override.body", { name: staff.full_name }) : t("override.bodyGeneric")}
          </DialogDescription>
        </DialogHeader>

        <div className="rounded-lg border bg-muted/40 p-2.5">
          <p className="text-[12px] font-bold leading-snug">{title}</p>
          {detail && <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">{detail}</p>}
        </div>

        <PinPad onComplete={submit} busy={busy} error={error} />
        <p className="text-center text-[10px] leading-snug text-muted-foreground">{t("override.auditNote")}</p>
      </DialogContent>
    </Dialog>
  );
}
