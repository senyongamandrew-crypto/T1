"use client";

/**
 * Taking a sale back.
 *
 * The mistake is usually found minutes after the customer walks out, so this is
 * today's sales at this branch, newest first, with the receipt number the
 * customer is holding. Voiding is Owner/Manager only (`sale.void`), needs a
 * reason, and writes new rows rather than deleting old ones:
 *
 *   · stock goes back on the shelf as `return_in` movements,
 *   · the tax postings are mirrored so the month nets out,
 *   · a tab is reduced, a deposit is released,
 *   · and the points are corrected — earned ones clawed back, spent ones returned.
 *
 * The toast tells the cashier exactly what the void moved, because "voided" on
 * its own does not tell them whether the shelf and the customer are square.
 */
import * as React from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { ReceiptText, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { useSession } from "@/components/providers/session-provider";
import { useI18n } from "@/lib/i18n/provider";
import { useFormat } from "@/lib/i18n/format";
import { getDb } from "@/lib/db";
import { ugx } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { platformErrorText } from "@/lib/platform/messages";
import { PosError, voidSale, type VoidedSale } from "@/lib/db/pos";
import type { Sale } from "@/types/domain";

export function VoidSaleSheet({
  open,
  onOpenChange,
  onVoided,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onVoided?: (result: VoidedSale) => void;
}) {
  const { t } = useI18n();
  const fmt = useFormat();
  const { business, branch, staff, role, can } = useSession();
  const canVoid = can("sale.void");

  const recent = useLiveQuery(async (): Promise<Sale[]> => {
    if (!branch?.id) return [];
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    const rows = await getDb().sales.where("branch_id").equals(branch.id).toArray();
    return rows
      .filter((sale) => sale.deleted_at === null && new Date(sale.sale_at).getTime() >= start.getTime())
      .sort((a, b) => b.sale_at.localeCompare(a.sale_at))
      .slice(0, 30);
  }, [branch?.id]);

  const [target, setTarget] = React.useState<Sale | null>(null);
  const [reason, setReason] = React.useState("");
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    if (open) {
      setTarget(null);
      setReason("");
      setBusy(false);
    }
  }, [open]);

  async function confirm() {
    if (!target || !business || !branch || !staff || !role) return;
    setBusy(true);
    try {
      const result = await voidSale({
        ctx: { business_id: business.id, branch_id: branch.id, staff: { id: staff.id, full_name: staff.full_name }, role },
        sale: target,
        reason,
      });
      toast.success(t("loyalty.voided"), {
        description: [
          `${result.unitsReturned} ${t("loyalty.unitsBack")}`,
          result.loyalty.reversed ? `−${result.loyalty.reversed} ${t("loyalty.pts")}` : null,
          result.loyalty.returned ? `+${result.loyalty.returned} ${t("loyalty.pts")}` : null,
          result.creditReversed ? `−${ugx(result.creditReversed)} ${t("loyalty.tab")}` : null,
        ]
          .filter(Boolean)
          .join(" · "),
      });
      onVoided?.(result);
      setTarget(null);
      setReason("");
    } catch (error) {
      toast.error(error instanceof PosError ? error.message : platformErrorText(error, t) || t("common.failed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <RotateCcw className="size-4" />
            {t("loyalty.voidTitle")}
          </DialogTitle>
          <DialogDescription>{t("loyalty.voidHint")}</DialogDescription>
        </DialogHeader>

        {!canVoid ? (
          <p className="rounded-lg border border-dashed px-3 py-6 text-center text-[11.5px] text-muted-foreground">
            {t("loyalty.voidOwnerOnly")}
          </p>
        ) : target ? (
          <div className="space-y-2.5">
            <div className="rounded-lg border border-destructive/30 bg-destructive/[0.06] p-2.5">
              <div className="text-[10px] font-bold uppercase tracking-wide text-destructive">
                {t("loyalty.voiding")}
              </div>
              <div className="mt-0.5 flex items-baseline justify-between gap-2">
                <span className="font-mono text-[12px] font-bold">{target.receipt_no}</span>
                <span className="text-[13px] font-bold tabular">{ugx(target.total)}</span>
              </div>
              <p className="mt-1 text-[10.5px] text-muted-foreground">
                {fmt.date(target.sale_at)} · {target.customer_name ?? t("loyalty.walkIn")}
              </p>
            </div>
            <Input
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder={t("loyalty.voidReason")}
              maxLength={160}
              autoFocus
              className="h-10"
            />
            <div className="flex gap-1.5">
              <Button variant="ghost" onClick={() => setTarget(null)} className="flex-1">
                {t("common.cancel")}
              </Button>
              <Button
                variant="destructive"
                onClick={() => void confirm()}
                disabled={busy || reason.trim().length < 5}
                className="flex-1"
              >
                {t("loyalty.voidConfirm")}
              </Button>
            </div>
          </div>
        ) : !recent ? (
          <Skeleton className="h-32 rounded-lg" />
        ) : recent.length === 0 ? (
          <p className="rounded-lg border border-dashed px-3 py-6 text-center text-[11.5px] text-muted-foreground">
            {t("loyalty.voidEmpty")}
          </p>
        ) : (
          <ul className="max-h-[52vh] divide-y overflow-auto rounded-lg border">
            {recent.map((sale) => (
              <li key={sale.id} className="flex items-center gap-2 px-2.5 py-2">
                <ReceiptText className="size-3.5 shrink-0 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline gap-1.5">
                    <span className="truncate font-mono text-[11px] font-bold">{sale.receipt_no}</span>
                    <span className="shrink-0 text-[10px] text-muted-foreground">
                      {fmt.time(sale.sale_at)}
                    </span>
                  </div>
                  <span className="block truncate text-[10px] text-muted-foreground">
                    {sale.customer_name ?? t("loyalty.walkIn")} · {sale.served_by_name}
                  </span>
                </div>
                <span className="shrink-0 text-[11.5px] font-bold tabular">{ugx(sale.total)}</span>
                {sale.status === "voided" ? (
                  <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-muted-foreground">
                    {t("loyalty.voidedBadge")}
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => setTarget(sale)}
                    className="shrink-0 rounded-md border px-2 py-1 text-[10px] font-bold uppercase tracking-wide text-destructive hover:bg-destructive/10"
                  >
                    {t("loyalty.void")}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}
