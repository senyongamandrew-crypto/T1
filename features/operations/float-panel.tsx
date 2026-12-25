"use client";

/**
 * The float: an agent's day, counted at both ends.
 *
 * Two states and no more — open, or closed — because the whole point of the
 * screen is that a hand-over is a single well-defined moment. The expected figure
 * is shown *before* the count is typed, never after: a cashier who sees the
 * expected number while counting is not counting, they are confirming.
 */
import * as React from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { Banknote, LockKeyhole } from "lucide-react";
import { toast } from "sonner";
import { useSession } from "@/components/providers/session-provider";
import { useFeature } from "@/lib/hooks/use-features";
import { useI18n } from "@/lib/i18n/provider";
import { useFormat } from "@/lib/i18n/format";
import { ugx } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { EmptyState } from "@/components/shared/bits";
import { PlatformLockedError } from "@/lib/platform/state";
import { FloatError, closeFloatShift, openFloatShift, openShift, recentFloatShifts, updateFloatShift, type FloatCtx } from "@/lib/db/float";
import { floatMath } from "@/lib/float";
import type { TranslationKey } from "@/lib/i18n";

export function FloatPanel() {
  const { t } = useI18n();
  const fmt = useFormat();
  const { business, branch, staff, role, can } = useSession();
  // Agent commission is its own feature: a shop that does not pay commission
  // still counts the drawer, it just does not get asked for the number.
  const commissionOn = useFeature("commission_tracking");

  const ctx: FloatCtx | null =
    business && branch && staff
      ? { business_id: business.id, branch_id: branch.id, staff: { id: staff.id, full_name: staff.full_name }, role }
      : null;

  const open = useLiveQuery(() => (branch ? openShift(branch.id) : Promise.resolve(undefined)), [branch?.id]);
  const history = useLiveQuery(
    () => (branch ? recentFloatShifts(branch.id, 6) : Promise.resolve([])),
    [branch?.id],
  );

  const [opening, setOpening] = React.useState("");
  const [commissions, setCommissions] = React.useState("");
  const [withdrawals, setWithdrawals] = React.useState("");
  const [counted, setCounted] = React.useState("");
  const [busy, setBusy] = React.useState(false);

  // A shift that is already running shows its stored totals, not empty inputs.
  React.useEffect(() => {
    if (!open) return;
    setCommissions(String(open.commissions));
    setWithdrawals(String(open.withdrawals));
  }, [open?.id, open?.commissions, open?.withdrawals]);

  const maths = open
    ? floatMath({
        opening_float: open.opening_float,
        commissions: Number(commissions || 0),
        withdrawals: Number(withdrawals || 0),
        counted: Number(counted || 0),
      })
    : null;

  async function start(e: React.FormEvent) {
    e.preventDefault();
    if (!ctx) return;
    setBusy(true);
    try {
      await openFloatShift({ ctx, opening_float: Number(opening || 0) });
      toast.success(t("float.opened"));
      setOpening("");
    } catch (err) {
      toast.error(t("float.error.generic"), { description: messageFor(err, t) });
    } finally {
      setBusy(false);
    }
  }

  async function saveTotals() {
    if (!ctx || !open) return;
    setBusy(true);
    try {
      await updateFloatShift({ ctx, shift: open, commissions: Number(commissions || 0), withdrawals: Number(withdrawals || 0) });
      toast.success(t("float.saved"));
    } catch (err) {
      toast.error(t("float.error.generic"), { description: messageFor(err, t) });
    } finally {
      setBusy(false);
    }
  }

  async function close() {
    if (!ctx || !open) return;
    if (counted.trim() === "") {
      toast.error(t("float.error.count"));
      return;
    }
    setBusy(true);
    try {
      const closed = await closeFloatShift({ ctx, shift: open, counted: Number(counted || 0) });
      // A closed shift always carries a variance (the write layer refuses
      // otherwise); the null case is only in the column's type.
      const variance = closed.variance ?? 0;
      toast.success(t("float.closed"), {
        description:
          variance === 0
            ? t("float.balanced")
            : `${variance > 0 ? t("float.over") : t("float.short")} · ${ugx(Math.abs(variance))}`,
      });
      setCounted("");
    } catch (err) {
      toast.error(t("float.error.generic"), { description: messageFor(err, t) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="hax-card overflow-hidden">
      <header className="flex items-center justify-between gap-2 border-b px-3.5 py-2.5">
        <h2 className="flex items-center gap-2 font-display text-[13px] font-bold">
          <Banknote className="size-4 text-muted-foreground" />
          {t("float.title")}
        </h2>
        {open ? <Badge variant="success">{t("float.statusOpen")}</Badge> : <Badge variant="default">{t("float.statusClosed")}</Badge>}
      </header>

      {open === undefined ? (
        <div className="p-3.5 text-[12px] text-muted-foreground">{t("common.loading")}</div>
      ) : !open ? (
        can("sale.create") ? (
          <form onSubmit={start} className="space-y-2.5 p-3.5">
            <p className="text-[11.5px] leading-snug text-muted-foreground">{t("float.openHint")}</p>
            <div className="space-y-1">
              <Label htmlFor="fl-open">{t("float.opening")}</Label>
              <Input id="fl-open" value={opening} onChange={(e) => setOpening(e.target.value)} inputMode="numeric" placeholder="0" />
            </div>
            <Button type="submit" className="w-full" disabled={busy}>
              {t("float.open")}
            </Button>
          </form>
        ) : (
          <EmptyState icon={Banknote} title={t("float.empty")} description={t("float.emptyHint")} />
        )
      ) : (
        <div className="space-y-2.5 p-3.5">
          <dl className="grid grid-cols-2 gap-2 text-[12px]">
            <div>
              <dt className="text-[10.5px] uppercase tracking-wide text-muted-foreground">{t("float.opening")}</dt>
              <dd className="font-bold">{ugx(open.opening_float)}</dd>
            </div>
            <div>
              <dt className="text-[10.5px] uppercase tracking-wide text-muted-foreground">{t("float.expected")}</dt>
              {/* Hidden until the count is typed in: a figure on screen while
                  counting is not a count, it is a confirmation. */}
              <dd className={counted.trim() === "" ? "font-bold text-muted-foreground" : "font-bold"}>
                {counted.trim() === "" ? "—" : ugx(maths?.expected ?? 0)}
              </dd>
            </div>
          </dl>

          {can("sale.create") ? (
            <>
              <div className={cn("grid gap-2", commissionOn && "sm:grid-cols-2")}>
                {commissionOn ? (
                  <div className="space-y-1">
                    <Label htmlFor="fl-comm">{t("float.commissions")}</Label>
                    <Input id="fl-comm" value={commissions} onChange={(e) => setCommissions(e.target.value)} inputMode="numeric" placeholder="0" />
                  </div>
                ) : null}
                <div className="space-y-1">
                  <Label htmlFor="fl-with">{t("float.withdrawals")}</Label>
                  <Input id="fl-with" value={withdrawals} onChange={(e) => setWithdrawals(e.target.value)} inputMode="numeric" placeholder="0" />
                </div>
              </div>
              <Button size="sm" variant="outline" className="w-full" disabled={busy} onClick={saveTotals}>
                {t("float.saveTotals")}
              </Button>

              <div className="space-y-1 border-t pt-2.5">
                <Label htmlFor="fl-count">{t("float.counted")}</Label>
                <Input id="fl-count" value={counted} onChange={(e) => setCounted(e.target.value)} inputMode="numeric" placeholder="0" />
                <p className="text-[10.5px] text-muted-foreground">{t("float.countedHint")}</p>
                {counted.trim() !== "" && maths ? (
                  <p className={maths.variance === 0 ? "text-[11.5px] font-semibold text-success" : "text-[11.5px] font-semibold text-destructive"}>
                    {maths.variance === 0
                      ? t("float.balanced")
                      : `${maths.variance > 0 ? t("float.over") : t("float.short")} · ${ugx(Math.abs(maths.variance))}`}
                  </p>
                ) : null}
              </div>
              <Button className="w-full" disabled={busy} onClick={close}>
                <LockKeyhole className="size-3.5" /> {t("float.close")}
              </Button>
            </>
          ) : (
            <p className="text-[11.5px] text-muted-foreground">{t("float.closedElsewhere")}</p>
          )}
        </div>
      )}

      {history && history.length > 0 ? (
        <div className="border-t bg-muted/20 px-3.5 py-2.5">
          <div className="hax-eyebrow mb-1.5">{t("float.history")}</div>
          <ul className="space-y-1">
            {history.map((shift) => (
              <li key={shift.id} className="flex items-center gap-2 text-[11px] text-muted-foreground">
                <span>{fmt.date(shift.closed_at ?? shift.opened_at)}</span>
                <span className="truncate">{shift.closed_by_name ?? shift.opened_by_name}</span>
                <span className="ml-auto shrink-0 font-mono font-bold">
                  {shift.variance === 0 ? t("float.balanced") : ugx(shift.variance)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

function messageFor(err: unknown, t: (key: TranslationKey) => string): string {
  if (err instanceof FloatError) return t(err.message as TranslationKey);
  if (err instanceof PlatformLockedError) {
    return t(err.code === "maintenance" ? "platform.toastMaintenance" : "platform.toastLocked");
  }
  return err instanceof Error ? err.message : "";
}
