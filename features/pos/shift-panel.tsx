"use client";

/**
 * The cashier's own till drawer.
 *
 * A cashier cannot open the dashboard (no profit, no owner reporting), but they
 * still have to start and close a shift. This is the smallest possible slice of
 * the dashboard: one open shift for the active branch, its expected cash, and
 * the two buttons. Scoped by business_id AND branch_id, like every other read.
 */

import * as React from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { Clock, Wallet } from "lucide-react";
import { toast } from "sonner";
import { platformErrorText } from "@/lib/platform/messages";
import { getDb } from "@/lib/db";
import { closeShift, openShift } from "@/lib/db/mutations";
import { computeShift, verdictOf } from "@/lib/shifts";
import { useSession } from "@/components/providers/session-provider";
import { useI18n } from "@/lib/i18n/provider";
import { useFormat } from "@/lib/i18n/format";
import { ugx } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import type { Payment, Sale, SaleItem, Shift, StockMovement, Expense } from "@/types/domain";

type ShiftState = { shift: Shift | null; expected: number; sales: number } | null;

const DEFAULT_FLOAT = 100_000;

function useBranchShift(businessId?: string, branchId?: string) {
  return useLiveQuery<ShiftState>(async () => {
    if (!businessId || !branchId) return null;
    const db = getDb();
    const shifts = await db.shifts.where("branch_id").equals(branchId).toArray();
    const open = shifts
      .filter((s) => s.status === "open" && s.business_id === businessId)
      .sort((a, b) => b.opened_at.localeCompare(a.opened_at))[0];
    if (!open) return { shift: null, expected: 0, sales: 0 };

    const [sales, payments, movements, expenses, momo] = await Promise.all([
      db.sales.where("branch_id").equals(branchId).toArray(),
      db.payments.where("branch_id").equals(branchId).toArray(),
      db.stock_movements.where("branch_id").equals(branchId).toArray(),
      db.expenses.where("branch_id").equals(branchId).toArray(),
      db.momo_parsed_messages.where("business_id").equals(businessId).toArray(),
    ]);
    const saleIds = sales.filter((s) => s.status === "completed").map((s) => s.id);
    const items: SaleItem[] = saleIds.length
      ? await db.sale_items.where("sale_id").anyOf(saleIds).toArray()
      : [];
    const math = computeShift({
      shift: open,
      payments: payments as Payment[],
      sales: sales as Sale[],
      saleItems: items,
      movements: movements as StockMovement[],
      expenses: expenses as Expense[],
      unmatchedMomo: momo.filter((m) => m.status === "needs_review" || m.status === "parsed").length,
      now: new Date(),
    });
    return {
      shift: open,
      expected: math.expectedCash,
      sales: math.cashIn,
    };
  }, [businessId, branchId]);
}

export function ShiftPanel({ compact = false }: { compact?: boolean }) {
  const { business, branch, staff, role, session, activeSession } = useSession();
  const { t } = useI18n();
  const fmt = useFormat();
  const state = useBranchShift(business?.id, branch?.id);

  const [counted, setCounted] = React.useState("");
  const [reason, setReason] = React.useState("");
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    if (state && state.shift) setCounted(String(Math.round(state.expected)));
  }, [state?.shift?.id, state?.expected]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!state) return null;

  const value = Number(counted.replace(/[^\d-]/g, "")) || 0;
  const verdict = verdictOf(counted === "" ? null : value, state.expected);
  const needsReason = verdict.amount !== 0;

  async function open() {
    if (!business || !branch || !staff) return;
    setBusy(true);
    try {
      await openShift({
        business_id: business.id,
        branch_id: branch.id,
        staff,
        role,
        device_id: session?.device_id ?? null,
        session_id: activeSession?.id ?? null,
        opening_float: DEFAULT_FLOAT,
      });
      toast.success(t("dash.shiftOpened"), { description: ugx(DEFAULT_FLOAT) });
    } catch (err) {
      toast.error(t("err.shiftOpen"), { description: platformErrorText(err, t) ?? (err instanceof Error ? err.message : undefined) });
    } finally {
      setBusy(false);
    }
  }

  async function close() {
    if (!business || !branch || !staff || !state?.shift) return;
    setBusy(true);
    try {
      const result = await closeShift({
        business_id: business.id,
        branch_id: branch.id,
        staff,
        role,
        device_id: session?.device_id ?? null,
        session_id: activeSession?.id ?? null,
        shift: state.shift,
        expected_cash: state.expected,
        expected_mtn: 0,
        expected_airtel: 0,
        counted_cash: value,
        reason,
      });
      if (result.status === "flagged") {
        toast.error(t("dash.closeFlagged"), {
          description: `${verdict.amount < 0 ? t("dash.short") : t("dash.over")} ${ugx(Math.abs(verdict.amount))}`,
        });
      } else {
        toast.success(t("dash.closeOk"));
      }
      setReason("");
    } catch (err) {
      toast.error(t("err.shiftClose"), { description: platformErrorText(err, t) ?? (err instanceof Error ? err.message : undefined) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className={cn("rounded-lg border bg-card p-3", compact ? "" : "hax-card")}>
      <div className="flex items-center gap-2">
        <span className="flex size-8 items-center justify-center rounded-lg bg-brand-soft">
          <Clock className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-[12.5px] font-bold leading-tight">{t("dash.shift")}</div>
          <div className="text-[10px] text-muted-foreground">
            {state.shift
              ? `${t("dash.shiftOpen")} · ${fmt.time(state.shift.opened_at)}`
              : t("dash.shiftNone")}
          </div>
        </div>
        {state.shift ? (
          <span className="text-right">
            <span className="block text-[9px] font-bold uppercase tracking-wide text-muted-foreground">
              {t("dash.expected")}
            </span>
            <span className="block text-[12.5px] font-bold tabular">{ugx(state.expected)}</span>
          </span>
        ) : null}
      </div>

      {state.shift ? (
        <div className="mt-2.5 space-y-2">
          <div className="flex items-end gap-2">
            <div className="flex-1">
              <Label htmlFor="shift-counted" className="text-[10.5px] uppercase tracking-wide text-muted-foreground">
                {t("dash.countedCash")}
              </Label>
              <Input
                id="shift-counted"
                value={counted}
                onChange={(e) => setCounted(e.target.value)}
                inputMode="numeric"
                className="mt-1 h-10 tabular"
              />
            </div>
            <Button onClick={close} disabled={busy || !counted || (needsReason && reason.trim().length < 5)}>
              <Wallet /> {t("dash.closeShift")}
            </Button>
          </div>
          {needsReason ? (
            <Input
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={t("dash.varianceReason")}
              className="h-9 text-[12px]"
            />
          ) : null}
        </div>
      ) : (
        <Button variant="outline" onClick={open} disabled={busy} className="mt-2.5 w-full">
          {t("dash.openShift")} · {ugx(DEFAULT_FLOAT)}
        </Button>
      )}
    </section>
  );
}
