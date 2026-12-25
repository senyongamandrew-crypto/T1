"use client";

/**
 * Pending Core Returns Board.
 *
 * The shop is holding a mechanic's money until an old part comes back. That is a
 * debt with a clock on it, so the board leads with the two questions the counter
 * actually asks:
 *
 *   · **Who owes us a part, and how many days do they have left?** (phone number
 *     first, because the next action is a call)
 *   · **What does the shop do when it arrives?** One tap refunds through the rail
 *     the customer chose and books the part into the Scrap / Rebuild bucket.
 *
 * A part that never arrives is not the cashier's decision: past the due date the
 * row offers *Keep deposit*, which needs an Owner/Manager PIN and converts the
 * hold into recognised income.
 */
import * as React from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { BadgeCheck, Phone, RotateCcw, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { useSession } from "@/components/providers/session-provider";
import { useI18n } from "@/lib/i18n/provider";
import { useFormat } from "@/lib/i18n/format";
import { ugx, ugxPlain } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { EmptyState } from "@/components/shared/bits";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ManagerOverrideDialog } from "@/components/rbac/manager-override-dialog";
import type { Approval } from "@/lib/db/staff";
import {
  CoreExchangeError,
  coreBoard,
  coreRefundMethodsFor,
  forfeitCore,
  returnCore,
  type CoreCtx,
} from "@/lib/db/core-exchange";
import {
  daysLeft,
  forfeitable,
  isOverdue,
  outstandingQty,
  refundFor,
  summariseCores,
} from "@/lib/core-exchange/ledger";
import type { CoreLedgerEntry } from "@/types/domain";
import type { CoreRefundMethod } from "@/lib/db/core-exchange";

const METHOD_KEY = {
  cash: "core.methodCash",
  mtn_momo: "core.methodMtn",
  airtel_money: "core.methodAirtel",
  credit: "core.methodCredit",
} as const;

export function CoreReturnsPanel() {
  const { t } = useI18n();
  const fmt = useFormat();
  const { business, branch, staff, role } = useSession();
  const ctx: CoreCtx | null =
    business && branch && staff && role
      ? { business_id: business.id, branch_id: branch.id, staff: { id: staff.id, full_name: staff.full_name }, role }
      : null;

  const data = useLiveQuery(
    async () => (branch?.id ? coreBoard(branch.id, new Date().toISOString()) : null),
    [branch?.id],
    null,
  );

  const [returning, setReturning] = React.useState<CoreLedgerEntry | null>(null);
  const [qty, setQty] = React.useState(1);
  const [method, setMethod] = React.useState<CoreRefundMethod>("cash");
  const [note, setNote] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [keeping, setKeeping] = React.useState<CoreLedgerEntry | null>(null);

  const open = data?.open ?? [];
  const summary = summariseCores(data?.all ?? [], new Date().toISOString());

  function openReturn(entry: CoreLedgerEntry) {
    setReturning(entry);
    setQty(outstandingQty(entry));
    setMethod("cash");
    setNote("");
  }

  async function confirmReturn() {
    if (!ctx || !returning) return;
    setBusy(true);
    try {
      const result = await returnCore({
        ctx,
        entryId: returning.id,
        qty,
        method,
        note,
      });
      toast.success(t("core.returned"), {
        description: `${returning.core_part_name} · ${ugx(result.refundUgx)}`,
      });
      setReturning(null);
    } catch (error) {
      toast.error(error instanceof CoreExchangeError ? error.message : t("common.failed"));
    } finally {
      setBusy(false);
    }
  }

  async function confirmForfeit(approval: Approval) {
    if (!ctx || !keeping) return;
    try {
      const result = await forfeitCore({ ctx, entryId: keeping.id, approval });
      toast.success(t("core.forfeited"), {
        description: `${keeping.core_part_name} · ${ugx(result.incomeUgx)}`,
      });
      setKeeping(null);
    } catch (error) {
      toast.error(error instanceof CoreExchangeError ? error.message : t("common.failed"));
    }
  }

  const refundPreview = returning ? refundFor(returning, qty) : 0;

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-3 gap-2">
        <div className="hax-card p-2.5">
          <div className="text-[9.5px] font-bold uppercase tracking-wide text-muted-foreground">
            {t("core.metricHeld")}
          </div>
          <div className="mt-0.5 font-display text-[15px] font-bold leading-none tabular">
            {ugx(summary.heldUgx)}
          </div>
        </div>
        <div className="hax-card p-2.5">
          <div className="text-[9.5px] font-bold uppercase tracking-wide text-muted-foreground">
            {t("core.metricUnits")}
          </div>
          <div className="mt-0.5 font-display text-[18px] font-bold leading-none tabular">
            {summary.unitsOut}
          </div>
        </div>
        <div className="hax-card p-2.5">
          <div className="text-[9.5px] font-bold uppercase tracking-wide text-muted-foreground">
            {t("core.metricLate")}
          </div>
          <div
            className={cn(
              "mt-0.5 font-display text-[18px] font-bold leading-none tabular",
              summary.overdueCount > 0 && "text-destructive",
            )}
          >
            {summary.overdueCount}
          </div>
        </div>
      </div>

      <section className="hax-card p-3">
        <div className="flex items-end justify-between gap-2">
          <div>
            <h2 className="text-[13px] font-bold leading-tight">{t("core.boardTitle")}</h2>
            <p className="mt-0.5 text-[10.5px] leading-snug text-muted-foreground">
              {t("core.boardHint")}
            </p>
          </div>
          {summary.overdueUgx > 0 ? (
            <span className="shrink-0 text-right text-[10px] tabular text-destructive">
              {t("core.lateValue", { amount: ugx(summary.overdueUgx) })}
            </span>
          ) : null}
        </div>

        {open.length === 0 ? (
          <div className="pt-3">
            <EmptyState
              icon={BadgeCheck}
              title={t("core.empty")}
              description={t("core.emptyHint")}
            />
          </div>
        ) : (
          <ul className="mt-2.5 divide-y">
            {open.map((entry) => {
              const left = daysLeft(entry, new Date().toISOString());
              const late = isOverdue(entry, new Date().toISOString());
              return (
                <li key={entry.id} className="py-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-[12.5px] font-semibold">
                          {entry.customer_name ?? t("core.walkIn")}
                        </span>
                        {late ? (
                          <Badge variant="danger" className="shrink-0">
                            {t("core.lateDays", { days: Math.abs(left) })}
                          </Badge>
                        ) : (
                          <Badge variant="muted" className="shrink-0">
                            {left === 0
                              ? t("core.dueToday")
                              : t("core.daysLeft", { days: left })}
                          </Badge>
                        )}
                      </div>
                      <div className="mt-0.5 truncate text-[11.5px] text-muted-foreground">
                        {entry.core_part_name} · {t("core.qtyOwed", { count: outstandingQty(entry) })}
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-muted-foreground">
                        <span className="tabular font-semibold text-foreground">
                          {ugx(forfeitable(entry))}
                        </span>
                        {entry.customer_phone ? (
                          <a
                            href={`tel:${entry.customer_phone}`}
                            className="inline-flex items-center gap-0.5 underline-offset-2 hover:underline"
                          >
                            <Phone className="size-2.5" aria-hidden />
                            {entry.customer_phone}
                          </a>
                        ) : (
                          <span>{t("core.noPhone")}</span>
                        )}
                        <span>{t("core.dueOn", { date: fmt.date(entry.due_date) })}</span>
                        {entry.receipt_no ? <span>{entry.receipt_no}</span> : null}
                      </div>
                    </div>
                  </div>
                  <div className="mt-1.5 flex gap-1.5">
                    <Button size="sm" className="h-8 gap-1" onClick={() => openReturn(entry)}>
                      <RotateCcw className="size-3.5" aria-hidden />
                      {t("core.takeBack")}
                    </Button>
                    {late ? (
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-8 gap-1 text-destructive"
                        onClick={() => setKeeping(entry)}
                      >
                        <TriangleAlert className="size-3.5" aria-hidden />
                        {t("core.keepDeposit")}
                      </Button>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <p className="px-1 text-[10px] leading-snug text-muted-foreground">
        {t("core.settledLine", {
          returned: summary.returnedCount,
          refunded: ugx(summary.refundedUgx),
          kept: ugx(summary.forfeitedUgx),
        })}
      </p>

      {/* the return ------------------------------------------------------ */}
      <Dialog open={Boolean(returning)} onOpenChange={(next) => !next && setReturning(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{t("core.returnTitle")}</DialogTitle>
            <DialogDescription>
              {returning
                ? `${returning.core_part_name} · ${returning.customer_name ?? t("core.walkIn")}`
                : ""}
            </DialogDescription>
          </DialogHeader>
          {returning ? (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold text-muted-foreground">
                  {t("core.qtyReturned")}
                </span>
                <div className="flex items-center rounded-lg border">
                  <button
                    type="button"
                    onClick={() => setQty((q) => Math.max(1, q - 1))}
                    className="h-9 w-9 text-muted-foreground hover:bg-muted"
                    aria-label="-"
                  >
                    −
                  </button>
                  <span className="w-8 text-center text-[12px] font-bold tabular">{qty}</span>
                  <button
                    type="button"
                    onClick={() => setQty((q) => Math.min(outstandingQty(returning), q + 1))}
                    className="h-9 w-9 text-muted-foreground hover:bg-muted"
                    aria-label="+"
                  >
                    +
                  </button>
                </div>
              </div>

              <div>
                <Label className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                  {t("core.refundMethod")}
                </Label>
                <div className="grid grid-cols-2 gap-1.5">
                  {coreRefundMethodsFor(returning).map((option) => (
                    <button
                      key={option}
                      type="button"
                      onClick={() => setMethod(option)}
                      className={cn(
                        "h-9 rounded-lg border px-2 text-[11.5px] font-semibold",
                        method === option
                          ? "border-foreground bg-foreground text-background"
                          : "text-muted-foreground hover:border-foreground/40",
                      )}
                    >
                      {t(METHOD_KEY[option])}
                    </button>
                  ))}
                </div>
              </div>

              <label className="block">
                <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                  {t("core.returnNote")}
                </span>
                <Input
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder={t("core.returnNotePlaceholder")}
                  className="h-9"
                />
              </label>

              <div className="flex items-center justify-between rounded-lg bg-muted/50 px-2.5 py-2">
                <span className="text-[11px] font-semibold text-muted-foreground">
                  {t("core.refundNow")}
                </span>
                <span className="font-display text-[16px] font-bold tabular">
                  {ugx(refundPreview)}
                </span>
              </div>
              <p className="text-[10px] leading-snug text-muted-foreground">
                {t("core.scrapNote")}
              </p>
              <Button className="w-full" disabled={busy} onClick={() => void confirmReturn()}>
                {t("core.confirmReturn")}
              </Button>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>

      {/* keeping the deposit --------------------------------------------- */}
      {keeping ? (
        <ManagerOverrideDialog
          open={Boolean(keeping)}
          onOpenChange={(next) => !next && setKeeping(null)}
          permission="credit.writeoff"
          title={t("core.keepDeposit")}
          detail={`${keeping.core_part_name} · ${ugxPlain(forfeitable(keeping))} · ${keeping.customer_name ?? t("core.walkIn")}`}
          reason={t("core.keepReason")}
          onApproved={confirmForfeit}
        />
      ) : null}
    </div>
  );
}
