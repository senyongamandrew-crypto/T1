"use client";

import * as React from "react";
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  CheckCircle2,
  Clock,
  Lock,
  ShieldAlert,
  Wallet,
} from "lucide-react";
import { toast } from "sonner";
import { platformErrorText } from "@/lib/platform/messages";
import { useSession } from "@/components/providers/session-provider";
import { useI18n } from "@/lib/i18n/provider";
import { useFormat } from "@/lib/i18n/format";
import { closeShift, openShift } from "@/lib/db/mutations";
import { verdictOf, VARIANCE_THRESHOLD } from "@/lib/shifts";
import { ugx } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { Section } from "@/components/shared/section";
import type { ShiftHistoryRow } from "@/lib/hooks/use-dashboard-data";
import type { Shift } from "@/types/domain";

const DEFAULT_FLOAT = 100_000;

export function ShiftWidget({
  shift,
  math,
  history,
  flagged,
}: {
  shift: Shift | null;
  math: import("@/lib/shifts").ShiftMath | null;
  history: ShiftHistoryRow[];
  flagged: number;
}) {
  const { t } = useI18n();
  const fmt = useFormat();
  const { business, branch, staff, role, can } = useSession();

  const [counted, setCounted] = React.useState("");
  const [reason, setReason] = React.useState("");
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    // Prefill with the expected figure: the attendant only edits a difference.
    if (math) setCounted(String(Math.round(math.expectedCash)));
  }, [math?.expectedCash, shift?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const countedValue = Number(counted.replace(/[^\d-]/g, "")) || 0;
  const verdict = verdictOf(counted === "" ? null : countedValue, math?.expectedCash ?? 0);
  const needsReason = verdict.amount !== 0;
  const canClose =
    Boolean(shift && math && business && branch && staff) &&
    counted !== "" &&
    (!needsReason || reason.trim().length >= 5) &&
    !busy;

  async function handleClose() {
    if (!shift || !math || !business || !branch || !staff) return;
    setBusy(true);
    try {
      const result = await closeShift({
        business_id: business.id,
        branch_id: branch.id,
        staff,
        role,
        shift,
        expected_cash: math.expectedCash,
        expected_mtn: math.expectedMtn,
        expected_airtel: math.expectedAirtel,
        counted_cash: countedValue,
        counted_mtn: math.expectedMtn,
        counted_airtel: math.expectedAirtel,
        reason,
      });
      if (result.status === "flagged") {
        toast.error(t("dash.closeFlagged"), {
          description: `${verdict.amount < 0 ? t("dash.short") : t("dash.over")} ${ugx(Math.abs(verdict.amount))} · ${t("dash.logged")}`,
        });
      } else {
        toast.success(t("dash.closeOk"), { description: t("dash.logged") });
      }
      setReason("");
    } catch (err) {
      toast.error(t("err.shiftClose"), {
        description: platformErrorText(err, t) ?? (err instanceof Error ? err.message : undefined),
      });
    } finally {
      setBusy(false);
    }
  }

  // Carry the previous drawer forward: what the last cash-up counted is the
  // float the next shift starts with.
  const suggestedFloat = history[0]?.counted ?? DEFAULT_FLOAT;

  async function handleOpen() {
    if (!business || !branch || !staff) return;
    setBusy(true);
    try {
      await openShift({ business_id: business.id, branch_id: branch.id, staff, role, opening_float: suggestedFloat });
      toast.success(t("dash.shiftOpened"), { description: ugx(suggestedFloat) });
    } catch (err) {
      toast.error(t("err.shiftOpen"), {
        description: platformErrorText(err, t) ?? (err instanceof Error ? err.message : undefined),
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section
      title={t("dash.shift")}
      action={flagged > 0 ? t("dash.shiftFlagged") : undefined}
      className={flagged > 0 ? "border-destructive/30" : undefined}
    >
      {!shift || !math ? (
        <div className="space-y-3">
          <p className="text-[12px] text-muted-foreground">{t("dash.noShift")}</p>
          <Button onClick={handleOpen} disabled={busy} className="w-full" size="sm">
            <Clock className="size-4" />
            {t("dash.openShift")} · {ugx(suggestedFloat)}
          </Button>
        </div>
      ) : (
        <div className="space-y-3">
          {/* who / when / float */}
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
            <span className="inline-flex items-center gap-1 font-bold uppercase tracking-wide text-brand-light">
              <span className="size-1.5 rounded-full bg-brand-light" aria-hidden />
              {t("dash.shiftOpen")}
            </span>
            <span>
              {t("dash.openedAt", {
                time: fmt.time(shift.opened_at),
                name: shift.opened_by_name.split(" ")[0],
              })}
            </span>
            <span className="ml-auto shrink-0 rounded bg-muted px-1.5 py-0.5 font-semibold tabular">
              {t("dash.openingFloat")} {ugx(shift.opening_float)}
            </span>
          </div>

          {/* expected vs counted — a hairline ledger, not nested cards */}
          <div className="-mx-3.5 grid grid-cols-2 divide-x divide-border border-y border-border">
            <div className="px-3.5 py-2.5">
              <div className="text-[9.5px] font-bold uppercase tracking-wide text-muted-foreground">
                {t("dash.expectedCash")}
              </div>
              <div className="mt-1 text-[16px] font-bold leading-none tabular">
                {ugx(math.expectedCash)}
              </div>
              <div className="mt-1 text-[9.5px] leading-tight text-muted-foreground">
                {t("dash.openingFloat")} + {ugx(math.cashIn)} − {t("dash.cashOut")} {ugx(math.cashOut)}
              </div>
            </div>
            <div className="px-3.5 py-2.5">
              <div className="text-[9.5px] font-bold uppercase tracking-wide text-muted-foreground">
                {t("dash.mtnCollected")} / {t("dash.airtelCollected")}
              </div>
              <div className="mt-1 text-[13px] font-bold leading-none tabular">
                {ugx(math.expectedMtn)}
                <span className="mx-1 text-muted-foreground/50">·</span>
                {ugx(math.expectedAirtel)}
              </div>
              <div className="mt-1 text-[9.5px] leading-tight text-muted-foreground">
                {t("dash.momoUnmatched", { count: math.unmatchedMomo })}
              </div>
            </div>
          </div>

          {/* count entry */}
          <div>
            <Label htmlFor="shift-counted" className="flex items-center gap-1.5">
              <Wallet className="size-3.5 text-muted-foreground" />
              {t("dash.countedCash")}
            </Label>
            <div className="relative mt-1.5">
              <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[11px] font-bold uppercase tracking-wide text-muted-foreground">
                UGX
              </span>
              <Input
                id="shift-counted"
                inputMode="numeric"
                value={counted ? Number(countedValue).toLocaleString("en-UG") : ""}
                onChange={(e) => setCounted(e.target.value)}
                className={cn(
                  "h-12 pl-11 font-display text-lg font-bold tabular",
                  verdict.severity === "alert" && "border-destructive/60 focus-visible:border-destructive",
                )}
              />
            </div>
            <p className="mt-1 text-[10px] text-muted-foreground">{t("dash.countedHint")}</p>
          </div>

          {/* variance */}
          <div
            className={cn(
              "flex items-center justify-between gap-2 border-l-2 pl-2.5",
              verdict.severity === "alert"
                ? "border-l-destructive text-destructive"
                : verdict.severity === "noise"
                  ? "border-l-warning text-warning"
                  : "border-l-success text-success",
            )}
          >
            <div className="flex min-w-0 items-center gap-1.5">
              {verdict.severity === "ok" ? (
                <CheckCircle2 className="size-4 shrink-0" />
              ) : (
                <AlertTriangle className="size-4 shrink-0" />
              )}
              <div className="min-w-0">
                <div className="text-[11px] font-bold uppercase tracking-wide">
                  {t("dash.variance")} ·{" "}
                  {verdict.direction === "balanced"
                    ? t("dash.balanced")
                    : verdict.direction === "short"
                      ? t("dash.short")
                      : t("dash.over")}
                </div>
                {verdict.severity === "alert" && (
                  <div className="mt-0.5 text-[10px] leading-tight opacity-90">{t("dash.closeWarning")}</div>
                )}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-0.5 font-display text-[14px] font-bold tabular">
              {verdict.direction === "short" && <ArrowDownRight className="size-3.5" />}
              {verdict.direction === "over" && <ArrowUpRight className="size-3.5" />}
              {ugx(Math.abs(verdict.amount))}
            </div>
          </div>

          {/* stock cross-check */}
          <div className="flex items-start gap-1.5 text-[10.5px] leading-snug">
            {math.stockGap === 0 ? (
              <>
                <CheckCircle2 className="mt-px size-3.5 shrink-0 text-success" />
                <span className="text-muted-foreground">
                  {t("dash.stockCheckOk", { count: math.unitsSold })}
                </span>
              </>
            ) : (
              <>
                <ShieldAlert className="mt-px size-3.5 shrink-0 text-destructive" />
                <span className="font-semibold text-destructive">
                  {t("dash.stockCheckBad", { count: Math.abs(math.stockGap) })}
                </span>
              </>
            )}
          </div>

          {needsReason && (
            <div>
              <Label htmlFor="shift-reason">{t("dash.varianceReason")}</Label>
              <Input
                id="shift-reason"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Counted twice with Patricia"
                className="mt-1.5"
              />
              <p className="mt-1 text-[10px] text-muted-foreground">{t("dash.varianceReasonHint")}</p>
            </div>
          )}

          <Button onClick={handleClose} disabled={!canClose} className="w-full" size="sm">
            <Lock className="size-4" />
            {busy ? t("common.loading") : t("dash.closeShift")}
          </Button>

          {verdict.severity === "alert" && !can("audit.view") && (
            <p className="text-center text-[10px] font-semibold text-destructive">
              {t("dash.awaitingReview")}
            </p>
          )}
        </div>
      )}

      {/* history */}
      {history.length > 0 && (
        <div className="mt-3 border-t pt-2.5">
          <div className="mb-1.5 flex items-center justify-between">
            <span className="text-[9.5px] font-bold uppercase tracking-[0.12em] text-muted-foreground">
              {t("dash.shiftHistory")}
            </span>
            <span className="text-[9.5px] tabular text-muted-foreground">±{ugx(VARIANCE_THRESHOLD)}</span>
          </div>
          <ul className="space-y-1">
            {history.map((row) => {
              const bad = Math.abs(row.variance) >= VARIANCE_THRESHOLD;
              return (
                <li key={row.shift.id} className="flex items-center gap-2 text-[11px]">
                  <span className="w-[74px] shrink-0 tabular text-muted-foreground">
                    {fmt.date(row.shift.closed_at ?? row.shift.opened_at)}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-muted-foreground">
                    {row.shift.opened_by_name.split(" ")[0]} → {row.shift.closed_by_name?.split(" ")[0] ?? "—"}
                  </span>
                  <span
                    className={cn(
                      "shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold tabular",
                      bad
                        ? "bg-destructive/12 text-destructive"
                        : Math.abs(row.variance) > 0
                          ? "bg-warning/12 text-warning"
                          : "bg-success/12 text-success",
                    )}
                  >
                    {row.variance === 0 ? t("dash.balanced") : `${row.variance < 0 ? "−" : "+"}${ugx(Math.abs(row.variance))}`}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </Section>
  );
}
