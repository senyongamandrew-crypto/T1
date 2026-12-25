"use client";

/**
 * "Open as tester" — the sheet that turns a sealed piece into counter stock.
 *
 * It exists because the honest answer to "where did it go?" has to be one tap,
 * not a write-off. The sheet shows what will happen before it happens: one piece
 * off the shelf, the cost that moves to Marketing, and the PAO the label states.
 *
 * Two controls are visible, because two are enforced in the database layer:
 *   · an Owner/Manager PIN (`ManagerOverrideDialog`), and
 *   · a *reason* when a tester of the same product and shade is already open.
 *
 * Nothing here is cosmetic: `openTester` refuses the write without the approval,
 * and refuses the duplicate without the override sentence.
 */

import * as React from "react";
import { FlaskConical, ShieldCheck, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { platformErrorText } from "@/lib/platform/messages";
import { useI18n } from "@/lib/i18n/provider";
import { useSession } from "@/components/providers/session-provider";
import { ugx } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ManagerOverrideDialog } from "@/components/rbac/manager-override-dialog";
import { TesterError, listActiveTesters, openTester } from "@/lib/db/testers";
import type { Approval } from "@/lib/db/staff";
import {
  PAO_MONTHS_OPTIONS,
  findOpenTester,
  paoLabel,
  testerCostUgx,
} from "@/lib/inventory/tester";
import { TESTER_REASONS, type TesterReason, type TesterRecord } from "@/types/domain";
import type { InventoryRow } from "./use-inventory-data";

const REASON_KEY: Record<TesterReason, `tester.reason.${TesterReason}`> = {
  COUNTER_TESTER: "tester.reason.COUNTER_TESTER",
  SALON_USE: "tester.reason.SALON_USE",
  EXPIRED_WRITE_OFF: "tester.reason.EXPIRED_WRITE_OFF",
};

export function TesterSheet({
  open,
  onOpenChange,
  row,
  onOpened,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The stock item the button was pressed on. Null while the sheet is closed. */
  row: InventoryRow | null;
  onOpened?: (tester: TesterRecord) => void;
}) {
  const { t } = useI18n();
  const { staff, role, branch, business } = useSession();

  const [variant, setVariant] = React.useState("");
  const [paoMonths, setPaoMonths] = React.useState<number | null>(12);
  const [reason, setReason] = React.useState<TesterReason>("COUNTER_TESTER");
  const [overrideOn, setOverrideOn] = React.useState(false);
  const [overrideReason, setOverrideReason] = React.useState("");
  const [note, setNote] = React.useState("");
  const [active, setActive] = React.useState<TesterRecord[]>([]);
  const [busy, setBusy] = React.useState(false);
  const [approvalOpen, setApprovalOpen] = React.useState(false);

  React.useEffect(() => {
    if (!open) return;
    setVariant("");
    setPaoMonths(12);
    setReason("COUNTER_TESTER");
    setOverrideOn(false);
    setOverrideReason("");
    setNote("");
    setBusy(false);
    setApprovalOpen(false);
    if (branch?.id) void listActiveTesters(branch.id).then(setActive);
  }, [open, branch?.id]);

  const cost = row
    ? testerCostUgx({
        avgCostPerBaseUnit: row.avg_cost_per_base_unit,
        product: row.product,
        defaultMultiplier: row.pack_size,
      })
    : 0;

  const clash = row
    ? findOpenTester(active, { productId: row.product.id, variant: variant || null })
    : null;
  const clashRow = clash ? active.find((row2) => row2.id === clash) ?? null : null;
  const overrideOk = !clash || (overrideOn && overrideReason.trim().length >= 5);

  async function submit(approval: Approval) {
    if (!row || !business || !branch || !staff) return;
    setBusy(true);
    try {
      const result = await openTester({
        ctx: {
          business_id: business.id,
          branch_id: branch.id,
          staff: { id: staff.id, full_name: staff.full_name },
          role: role ?? staff.role,
        },
        product: row.product,
        variant: variant || null,
        paoMonths,
        reason,
        overrideReason: clash ? overrideReason : null,
        note: note || null,
        approval,
      });
      toast.success(t("tester.opened"), {
        description: `${row.product.name}${variant ? ` (${variant})` : ""} · ${ugx(result.expense.amount)} → ${t("cat.marketing")}`,
      });
      onOpened?.(result.tester);
      setApprovalOpen(false);
      onOpenChange(false);
    } catch (error) {
      toast.error(
        error instanceof TesterError
          ? error.message
          : platformErrorText(error, t) || t("common.failed"),
      );
    } finally {
      setBusy(false);
    }
  }

  if (!row) return null;

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <FlaskConical className="size-4" />
              {t("tester.openTitle")}
            </DialogTitle>
            <DialogDescription>{t("tester.openHint")}</DialogDescription>
          </DialogHeader>

          <div className="flex items-center gap-2 rounded-lg border bg-muted/40 p-2">
            <span className="flex size-9 items-center justify-center rounded-lg bg-muted text-base">
              {row.product.emoji ?? "📦"}
            </span>
            <div className="min-w-0 flex-1">
              <div className="truncate text-[12.5px] font-bold">{row.product.name}</div>
              <div className="text-[10.5px] text-muted-foreground tabular">
                {row.display_qty} {row.display_unit} · {t("tester.unitsTaken", { count: 1 })}
              </div>
            </div>
            <div className="text-right">
              <div className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                {t("tester.cost")}
              </div>
              <div className="font-display text-[14px] font-bold tabular">{ugx(cost)}</div>
            </div>
          </div>

          <label className="block">
            <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
              {t("tester.variant")}
            </span>
            <Input
              value={variant}
              onChange={(e) => {
                setVariant(e.target.value);
                setOverrideOn(false);
              }}
              placeholder={t("tester.variantPlaceholder")}
              maxLength={40}
            />
          </label>

          <div>
            <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
              {t("tester.pao")}
            </span>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => setPaoMonths(null)}
                aria-pressed={paoMonths === null}
                className={cn(
                  "h-8 rounded-md border px-2 text-[11px] font-bold",
                  paoMonths === null
                    ? "border-foreground bg-foreground text-background"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {t("tester.paoNone")}
              </button>
              {PAO_MONTHS_OPTIONS.map((months) => (
                <button
                  key={months}
                  type="button"
                  onClick={() => setPaoMonths(months)}
                  aria-pressed={paoMonths === months}
                  className={cn(
                    "h-8 rounded-md border px-2 text-[11px] font-bold tabular",
                    paoMonths === months
                      ? "border-foreground bg-foreground text-background"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {paoLabel(months)}
                </button>
              ))}
            </div>
          </div>

          <div>
            <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
              {t("tester.reason")}
            </span>
            <div className="grid grid-cols-3 gap-1.5">
              {TESTER_REASONS.map((key) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setReason(key)}
                  aria-pressed={reason === key}
                  className={cn(
                    "min-h-9 rounded-md border px-1.5 text-[10.5px] font-bold leading-tight",
                    reason === key
                      ? "border-foreground bg-foreground text-background"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {t(REASON_KEY[key])}
                </button>
              ))}
            </div>
          </div>

          {clash ? (
            <div className="rounded-lg border border-warning/40 bg-warning/10 p-2">
              <div className="flex items-start gap-1.5 text-[11px] font-semibold text-foreground">
                <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-warning" />
                <span>
                  {t("tester.duplicate")}
                  {clashRow?.sku_variant ? ` · ${clashRow.sku_variant}` : ""}
                </span>
              </div>
              <label className="mt-2 flex items-center gap-2 text-[11px] font-semibold">
                <input
                  type="checkbox"
                  checked={overrideOn}
                  onChange={(e) => setOverrideOn(e.target.checked)}
                  className="size-3.5"
                />
                {t("tester.override")}
              </label>
              {overrideOn ? (
                <div className="mt-1.5">
                  <Input
                    value={overrideReason}
                    onChange={(e) => setOverrideReason(e.target.value)}
                    placeholder={t("tester.overridePlaceholder")}
                    maxLength={120}
                    className="h-9"
                  />
                  <p className="mt-1 text-[10px] text-muted-foreground">{t("tester.overrideHint")}</p>
                </div>
              ) : null}
            </div>
          ) : null}

          <label className="block">
            <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
              {t("tester.closeNote")}
            </span>
            <Input
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={t("tester.overridePlaceholder")}
              maxLength={120}
            />
          </label>

          <p className="flex items-start gap-1.5 rounded-lg bg-muted px-2 py-1.5 text-[10.5px] leading-snug text-muted-foreground">
            <ShieldCheck className="mt-0.5 size-3.5 shrink-0" />
            {t("tester.approvalNeeded")}
          </p>

          <Button
            onClick={() => setApprovalOpen(true)}
            disabled={busy || !overrideOk}
            className="w-full"
          >
            <FlaskConical className="size-4" />
            {t("tester.open")}
          </Button>
        </DialogContent>
      </Dialog>

      <ManagerOverrideDialog
        open={approvalOpen}
        onOpenChange={setApprovalOpen}
        permission="stock.adjust"
        title={t("tester.openTitle")}
        detail={`${row.product.name}${variant ? ` (${variant})` : ""} · ${ugx(cost)} → ${t("cat.marketing")}`}
        reason={overrideReason || note || null}
        onApproved={async (approval) => {
          await submit(approval);
        }}
      />
    </>
  );
}
