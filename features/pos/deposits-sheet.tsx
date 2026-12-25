"use client";

/**
 * The empties sheet — the other half of a crate deposit.
 *
 * A depot that charges a deposit but cannot give it back is holding a customer's
 * money under a switch it flipped once. So the till carries the queue: every
 * piece still out, who is holding it, and one tap to refund when it comes back.
 *
 * The list is read from the branch's held rows, never from the cart — a refund
 * happens days later, at a different shift, often by a different cashier.
 */
import * as React from "react";
import { PackageOpen, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { useSession } from "@/components/providers/session-provider";
import { useI18n } from "@/lib/i18n/provider";
import { ugx } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { listHeldDeposits, refundDeposit, summariseHeld, DepositError } from "@/lib/db/deposits";
import type { CrateDeposit } from "@/types/domain";

export function DepositsSheet({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useI18n();
  const { business, branch, staff, role } = useSession();
  const [rows, setRows] = React.useState<CrateDeposit[] | null>(null);
  const [busy, setBusy] = React.useState<string | null>(null);

  const load = React.useCallback(async () => {
    if (!branch?.id) return;
    setRows(await listHeldDeposits(branch.id));
  }, [branch?.id]);

  React.useEffect(() => {
    if (!open) return;
    setRows(null);
    void load();
  }, [open, load]);

  const summary = summariseHeld(rows ?? []);

  async function refund(row: CrateDeposit) {
    if (!business || !branch || !staff) return;
    setBusy(row.id);
    try {
      await refundDeposit({
        ctx: {
          business_id: business.id,
          branch_id: branch.id,
          staff: { id: staff.id, full_name: staff.full_name },
          role: role ?? staff.role,
        },
        id: row.id,
      });
      toast.success(t("deposit.refunded"), {
        description: `${row.product_name} · ${ugx(row.amount_ugx)}`,
      });
      await load();
    } catch (error) {
      // A second tap on a slow phone must not refund twice — say so plainly.
      toast.error(
        error instanceof DepositError ? error.message : t("common.failed"),
      );
    } finally {
      setBusy(null);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <PackageOpen className="size-4" />
            {t("deposit.held")}
          </DialogTitle>
          <DialogDescription>{t("deposit.heldHint")}</DialogDescription>
        </DialogHeader>

        {rows === null ? (
          <div className="space-y-2">
            <Skeleton className="h-14 w-full" />
            <Skeleton className="h-14 w-full" />
          </div>
        ) : rows.length === 0 ? (
          <p className="rounded-lg border border-dashed p-5 text-center text-[12px] text-muted-foreground">
            {t("deposit.none")}
          </p>
        ) : (
          <>
            <div className="flex items-center justify-between rounded-lg bg-muted px-3 py-2 text-[11px]">
              <span className="font-semibold text-muted-foreground">
                {t("deposit.totalHeld", { count: summary.count, amount: ugx(summary.amount) })}
              </span>
              <span className="font-display text-[13px] font-bold tabular">
                {summary.pieces}
              </span>
            </div>
            <ul className="max-h-[46dvh] space-y-1.5 overflow-y-auto">
              {rows.map((row) => (
                <li
                  key={row.id}
                  className="flex items-center gap-2 rounded-lg border p-2"
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[12px] font-bold">{row.product_name}</div>
                    <div className="text-[10.5px] text-muted-foreground tabular">
                      {row.quantity} × {ugx(row.unit_deposit)} · {ugx(row.amount_ugx)}
                    </div>
                    <div className="truncate text-[10px] text-muted-foreground">
                      {row.receipt_no} ·{" "}
                      {row.customer_name
                        ? t("deposit.heldBy", { name: row.customer_name })
                        : t("deposit.walkIn")}
                    </div>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void refund(row)}
                    disabled={busy === row.id}
                  >
                    <Undo2 className="size-3.5" />
                    {t("deposit.refund")}
                  </Button>
                </li>
              ))}
            </ul>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
