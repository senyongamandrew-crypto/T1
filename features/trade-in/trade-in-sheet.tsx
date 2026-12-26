"use client";

/**
 * Trade-in desk.
 *
 * The shop buys a used phone from a walk-in. Three numbers decide whether that is
 * a good idea, and all three are visible before anything is signed: what the
 * model sells for in A condition, what the cosmetic grade takes off, and what
 * each specific fault takes off. The appraised value is the cost the device
 * enters stock at — not a hopeful sticker — and the same figure is the credit the
 * customer can spend on the next bill.
 *
 * Accepting needs a manager's PIN: it is the moment the shop hands over value for
 * a phone it has only looked at.
 */
import * as React from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { ArrowLeftRight, BadgeCheck, Loader2, Smartphone, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { useSession } from "@/components/providers/session-provider";
import { useI18n } from "@/lib/i18n/provider";
import { useFormat } from "@/lib/i18n/format";
import { ugx } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { NumericInput } from "@/components/ui/numeric-input";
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
  TradeInError,
  acceptTradeIn,
  recentTradeIns,
  rejectTradeIn,
  saveQuote,
  type TradeInCtx,
} from "@/lib/db/trade-ins";
import {
  BATTERY_DEDUCTION_SHARE,
  BATTERY_FLOOR_PCT,
  STANDARD_FAULTS,
  appraise,
  defaultDeduction,
} from "@/lib/trade-in/valuation";
import type { TradeInGrade, TradeInStatus, TradeInTicket } from "@/types/domain";

const statusKey = (status: TradeInStatus) =>
  status === "QUOTED"
    ? ("tradeIn.statusQuoted" as const)
    : status === "ACCEPTED"
      ? ("tradeIn.statusAccepted" as const)
      : status === "RESTOCKED"
        ? ("tradeIn.statusRestocked" as const)
        : ("tradeIn.statusRejected" as const);

const statusVariant: Record<TradeInStatus, "outline" | "success" | "muted" | "danger"> = {
  QUOTED: "outline",
  ACCEPTED: "success",
  RESTOCKED: "muted",
  REJECTED: "danger",
};

const GRADES: TradeInGrade[] = ["A", "B", "C"];

export function TradeInSheet({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useI18n();
  const { business, branch, staff, role } = useSession();
  const ctx: TradeInCtx | null =
    business && branch && staff && role
      ? { business_id: business.id, branch_id: branch.id, staff: { id: staff.id, full_name: staff.full_name }, role }
      : null;

  const [model, setModel] = React.useState("");
  const [imei, setImei] = React.useState("");
  const [storage, setStorage] = React.useState("");
  const [battery, setBattery] = React.useState("");
  const [grade, setGrade] = React.useState<TradeInGrade>("B");
  const [base, setBase] = React.useState("");
  const [checked, setChecked] = React.useState<Record<string, boolean>>({});
  const [amounts, setAmounts] = React.useState<Record<string, string>>({});
  const [name, setName] = React.useState("");
  const [phone, setPhone] = React.useState("");
  const [quote, setQuote] = React.useState<TradeInTicket | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [pinOn, setPinOn] = React.useState(false);

  React.useEffect(() => {
    if (!open) return;
    setModel("");
    setImei("");
    setStorage("");
    setBattery("");
    setGrade("B");
    setBase("");
    setChecked({});
    setAmounts({});
    setName("");
    setPhone("");
    setQuote(null);
    setBusy(false);
    setPinOn(false);
  }, [open]);

  const baseValue = Math.round(Number(base.replace(/[^\d]/g, "")) || 0);
  const faults = STANDARD_FAULTS.filter((row) => checked[row.defect]).map((row) => ({
    defect: row.defect,
    deduction_ugx: Math.max(0, Math.round(Number((amounts[row.defect] ?? "").replace(/[^\d]/g, "")) || 0)),
  }));
  const batteryPct = battery.trim() ? Math.max(0, Math.min(100, Math.round(Number(battery) || 0))) : null;
  const appraisal = appraise({ baseValueUgx: baseValue, grade, batteryHealthPct: batteryPct, faults });
  const canQuote =
    Boolean(ctx) &&
    model.trim().length >= 2 &&
    /^\d{15}$/.test(imei.replace(/[^\d]/g, "")) &&
    baseValue >= 1_000 &&
    appraisal.appraisedValueUgx > 0 &&
    name.trim().length >= 2 &&
    phone.replace(/[^\d]/g, "").length >= 9;

  function toggleFault(defect: string) {
    setChecked((current) => {
      const next = { ...current, [defect]: !current[defect] };
      if (next[defect] && !amounts[defect]) {
        setAmounts((rows) => ({ ...rows, [defect]: String(defaultDeduction(defect, baseValue)) }));
      }
      return next;
    });
  }

  async function quoteDevice() {
    if (!ctx || !canQuote) return;
    setBusy(true);
    try {
      const ticket = await saveQuote({
        ctx,
        draft: {
          device_model: model,
          imei,
          storage: storage || null,
          battery_health_pct: batteryPct,
          cosmetic_grade: grade,
          faults,
          base_value_ugx: baseValue,
          customer_name: name,
          customer_phone: phone,
        },
      });
      setQuote(ticket);
      toast.success(t("tradeIn.quoted"), {
        description: `${ticket.ticket_no} · ${ugx(ticket.appraised_value_ugx)}`,
      });
    } catch (error) {
      toast.error(error instanceof TradeInError ? error.message : t("common.failed"));
    } finally {
      setBusy(false);
    }
  }

  async function accept(approval: Approval | null) {
    if (!ctx || !quote || !approval) return;
    setBusy(true);
    try {
      const result = await acceptTradeIn({ ctx, ticket: quote, approval });
      toast.success(t("tradeIn.accepted"), {
        description: `${result.ticket.ticket_no} · ${ugx(result.ticket.appraised_value_ugx)} · ${result.product.sku}`,
      });
      setQuote(null);
      onOpenChange(false);
    } catch (error) {
      toast.error(error instanceof TradeInError ? error.message : t("common.failed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-h-[92vh] max-w-md overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <ArrowLeftRight className="size-4" />
              {t("tradeIn.title")}
            </DialogTitle>
            <DialogDescription>{t("tradeIn.subtitle")}</DialogDescription>
          </DialogHeader>

          <div className="space-y-2.5">
            <div className="grid grid-cols-2 gap-2">
              <Label className="block col-span-2">
                <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                  {t("tradeIn.deviceModel")}
                </span>
                <Input
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  placeholder={t("tradeIn.modelPlaceholder")}
                  className="h-10"
                />
              </Label>
              <Label className="block">
                <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                  {t("tradeIn.imei")}
                </span>
                <Input
                  value={imei}
                  onChange={(e) => setImei(e.target.value)}
                  placeholder="3567…"
                  autoComplete="off"
                  inputMode="numeric"
                  className="h-10 font-mono text-[11.5px]"
                />
              </Label>
              <Label className="block">
                <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                  {t("tradeIn.storage")}
                </span>
                <Input
                  value={storage}
                  onChange={(e) => setStorage(e.target.value)}
                  placeholder={t("tradeIn.storagePlaceholder")}
                  className="h-10"
                />
              </Label>
              <Label className="block">
                <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                  {t("tradeIn.battery")}
                </span>
                <NumericInput
                  value={battery === "" ? null : Number(battery)}
                  min={0}
                  max={100}
                  onValueChange={(next) => setBattery(next == null ? "" : String(next))}
                  placeholder="88"
                  className="h-10"
                />
              </Label>
              <Label className="block">
                <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                  {t("tradeIn.baseValue")}
                </span>
                <Input
                  value={base}
                  onChange={(e) => setBase(e.target.value)}
                  inputMode="numeric"
                  placeholder={t("tradeIn.baseValue")}
                  className="h-10 font-semibold tabular"
                />
              </Label>
            </div>
            {batteryPct !== null && batteryPct < BATTERY_FLOOR_PCT ? (
              <p className="-mt-1 flex items-center gap-1 text-[10px] font-semibold text-warning">
                <TriangleAlert className="size-3" />
                {t("tradeIn.batteryWarn", {
                  pct: BATTERY_FLOOR_PCT,
                  share: Math.round(BATTERY_DEDUCTION_SHARE * 100),
                })}
              </p>
            ) : (
              <p className="-mt-1 text-[10px] leading-snug text-muted-foreground">{t("tradeIn.baseValueHint")}</p>
            )}

            <div>
              <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                {t("tradeIn.grade")}
              </span>
              <div className="grid grid-cols-3 gap-1.5">
                {GRADES.map((value) => (
                  <button
                    key={value}
                    type="button"
                    onClick={() => setGrade(value)}
                    className={cn(
                      "h-9 rounded-lg border text-[10.5px] font-semibold leading-tight",
                      grade === value
                        ? "border-brand bg-brand-soft text-brand-ink"
                        : "bg-card text-muted-foreground",
                    )}
                  >
                    {value === "A"
                      ? t("tradeIn.gradeA")
                      : value === "B"
                        ? t("tradeIn.gradeB")
                        : t("tradeIn.gradeC")}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                {t("tradeIn.faults")}
              </span>
              <div className="space-y-1">
                {STANDARD_FAULTS.map((row) => {
                  const on = Boolean(checked[row.defect]);
                  return (
                    <div key={row.defect} className="flex items-center gap-2">
                      <label className="flex min-w-0 flex-1 items-center gap-1.5 text-[11px]">
                        <input
                          type="checkbox"
                          checked={on}
                          onChange={() => toggleFault(row.defect)}
                          className="size-4 shrink-0 accent-[var(--primary)]"
                        />
                        <span className="min-w-0 truncate">{row.defect}</span>
                      </label>
                      {on ? (
                        <Input
                          value={amounts[row.defect] ?? ""}
                          onChange={(e) => setAmounts((rows) => ({ ...rows, [row.defect]: e.target.value }))}
                          inputMode="numeric"
                          aria-label={`${row.defect}`}
                          className="h-8 w-24 text-right text-[11px] tabular"
                        />
                      ) : (
                        <span className="w-24 text-right text-[10px] text-muted-foreground tabular">
                          {t("tradeIn.deduction", { amount: ugx(defaultDeduction(row.defect, baseValue)) })}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="rounded-lg border border-brand/30 bg-brand-soft/40 p-2.5">
              <div className="flex items-baseline justify-between">
                <span className="text-[10px] font-bold uppercase tracking-wide text-brand-ink">
                  {t("tradeIn.appraised")}
                </span>
                <span className="font-display text-[20px] font-bold leading-none tabular">
                  {ugx(appraisal.appraisedValueUgx)}
                </span>
              </div>
              <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[10px] text-muted-foreground">
                <span>{t("tradeIn.deduction", { amount: ugx(appraisal.gradeDeductionUgx) })}</span>
                {appraisal.batteryDeductionUgx > 0 ? (
                  <span className="inline-flex items-center gap-1 text-warning">
                    <TriangleAlert className="size-3" />
                    {t("tradeIn.deduction", { amount: ugx(appraisal.batteryDeductionUgx) })}
                  </span>
                ) : null}
                <span>{t("tradeIn.deduction", { amount: ugx(appraisal.faultDeductionUgx) })}</span>
              </div>
              <p className="mt-1 text-[10px] font-semibold text-brand-ink">
                {t("tradeIn.suggestedResale", { amount: ugx(appraisal.suggestedResaleUgx) })}
              </p>
            </div>

            <div className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
              {t("tradeIn.customer")}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <Label className="block">
                <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                  {t("tradeIn.customerName")}
                </span>
                <Input value={name} onChange={(e) => setName(e.target.value)} className="h-10" />
              </Label>
              <Label className="block">
                <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                  {t("tradeIn.customerPhone")}
                </span>
                <Input
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  inputMode="tel"
                  className="h-10 tabular"
                />
              </Label>
            </div>

            {quote ? (
              <div className="space-y-1.5 rounded-lg border border-success/40 bg-success/5 p-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11.5px] font-bold">{quote.ticket_no}</span>
                  <Badge variant="success" size="sm">
                    {t(statusKey(quote.status))}
                  </Badge>
                </div>
                <p className="text-[10.5px] text-muted-foreground">
                  {t("tradeIn.intakeNote", { amount: ugx(quote.appraised_value_ugx) })}
                </p>
                <Button
                  className="w-full gap-1.5"
                  disabled={busy}
                  onClick={() => setPinOn(true)}
                >
                  <BadgeCheck className="size-4" />
                  {t("tradeIn.accept")}
                </Button>
              </div>
            ) : (
              <>
                <Button className="w-full gap-1.5" onClick={() => void quoteDevice()} disabled={!canQuote || busy}>
                  {busy ? <Loader2 className="size-4 animate-spin" /> : <Smartphone className="size-4" />}
                  {t("tradeIn.saveQuote")}
                </Button>
                {model.trim().length < 2 ? (
                  <p className="text-center text-[10px] text-muted-foreground">{t("tradeIn.needModel")}</p>
                ) : baseValue < 1_000 ? (
                  <p className="text-center text-[10px] text-muted-foreground">{t("tradeIn.needBase")}</p>
                ) : null}
              </>
            )}
          </div>
        </DialogContent>
      </Dialog>

      {ctx ? (
        <ManagerOverrideDialog
          open={pinOn}
          onOpenChange={setPinOn}
          permission="stock.adjust"
          title={t("tradeIn.accept")}
          detail={`${model} · ${ugx(quote?.appraised_value_ugx ?? appraisal.appraisedValueUgx)}`}
          reason={t("tradeIn.title")}
          onApproved={async (approval) => {
            setPinOn(false);
            await accept(approval);
          }}
        />
      ) : null}
    </>
  );
}

/* -------------------------------------------------------------------------- */
/* Operations tab                                                             */
/* -------------------------------------------------------------------------- */

export function TradeInPanel() {
  const { t } = useI18n();
  const fmt = useFormat();
  const { business, branch, staff, role } = useSession();
  const [sheet, setSheet] = React.useState(false);
  const [refusing, setRefusing] = React.useState<TradeInTicket | null>(null);
  const [reason, setReason] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const ctx: TradeInCtx | null =
    business && branch && staff && role
      ? { business_id: business.id, branch_id: branch.id, staff: { id: staff.id, full_name: staff.full_name }, role }
      : null;
  const rows = useLiveQuery(
    async () => (branch?.id ? recentTradeIns(branch.id, 25) : []),
    [branch?.id],
    [],
  );

  const openCredit = (rows ?? []).filter((row) => row.status === "ACCEPTED" && !row.linked_sale_id);
  const creditTotal = openCredit.reduce((sum, row) => sum + row.appraised_value_ugx, 0);

  async function refuse() {
    if (!ctx || !refusing) return;
    setBusy(true);
    try {
      await rejectTradeIn({ ctx, ticket: refusing, reason });
      toast.success(t("tradeIn.rejected"), { description: refusing.ticket_no });
      setRefusing(null);
      setReason("");
    } catch (error) {
      toast.error(error instanceof TradeInError ? error.message : t("common.failed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-3 gap-2">
        <div className="hax-card p-2.5">
          <div className="text-[9.5px] font-bold uppercase tracking-wide text-muted-foreground">
            {t("tradeIn.openCredits")}
          </div>
          <div className="mt-0.5 font-display text-[18px] font-bold leading-none tabular">
            {openCredit.length}
          </div>
        </div>
        <div className="hax-card p-2.5">
          <div className="text-[9.5px] font-bold uppercase tracking-wide text-muted-foreground">
            {t("tradeIn.appraised")}
          </div>
          <div className="mt-0.5 font-display text-[15px] font-bold leading-none tabular">
            {ugx(creditTotal)}
          </div>
        </div>
        <div className="hax-card p-2.5">
          <div className="text-[9.5px] font-bold uppercase tracking-wide text-muted-foreground">
            {t("tradeIn.recent")}
          </div>
          <div className="mt-0.5 font-display text-[18px] font-bold leading-none tabular">
            {(rows ?? []).length}
          </div>
        </div>
      </div>

      <Button className="w-full gap-1.5" onClick={() => setSheet(true)}>
        <ArrowLeftRight className="size-4" />
        {t("tradeIn.newQuote")}
      </Button>

      {openCredit.length > 0 ? (
        <section className="hax-card p-3">
          <h3 className="font-display text-[13px] font-bold">{t("tradeIn.openCredits")}</h3>
          <p className="text-[10px] text-muted-foreground">{t("tradeIn.openCreditsHint")}</p>
          <ul className="mt-1.5 divide-y">
            {openCredit.map((row) => (
              <li key={row.id} className="flex items-center justify-between gap-2 py-1.5">
                <div className="min-w-0">
                  <div className="text-[11.5px] font-semibold">
                    {row.ticket_no} · {row.device_model}
                  </div>
                  <div className="truncate font-mono text-[10px] text-muted-foreground">{row.imei}</div>
                </div>
                <span className="shrink-0 text-[12px] font-bold tabular">{ugx(row.appraised_value_ugx)}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : (
        <p className="text-center text-[10.5px] text-muted-foreground">{t("tradeIn.noCredits")}</p>
      )}

      <section className="hax-card p-3">
        <h3 className="font-display text-[13px] font-bold">{t("tradeIn.recent")}</h3>
        {(rows ?? []).length === 0 ? (
          <EmptyState icon={ArrowLeftRight} title={t("tradeIn.empty")} description={t("tradeIn.emptyHint")} />
        ) : (
          <ul className="mt-2 divide-y">
            {(rows ?? []).map((row) => (
              <li key={row.id} className="flex items-start gap-2 py-2">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[12px] font-semibold">
                    {row.ticket_no} · {row.device_model}
                  </div>
                  <div className="truncate text-[10px] text-muted-foreground">
                    {row.customer_name} · {t("tradeIn.faultsCount", { count: row.fault_checklist.length })} ·{" "}
                    {fmt.date(row.created_at)}
                  </div>
                  {row.approved_by_name ? (
                    <div className="truncate text-[10px] text-success">
                      {t("tradeIn.approvedBy", { name: row.approved_by_name })}
                    </div>
                  ) : null}
                  {row.status === "QUOTED" ? (
                    <button
                      type="button"
                      onClick={() => {
                        setRefusing(row);
                        setReason("");
                      }}
                      className="mt-1 text-[10px] font-bold uppercase tracking-wide text-destructive underline-offset-2 hover:underline"
                    >
                      {t("tradeIn.reject")}
                    </button>
                  ) : null}
                </div>
                <div className="shrink-0 text-right">
                  <Badge variant={statusVariant[row.status]} size="sm">
                    {t(statusKey(row.status))}
                  </Badge>
                  <div className="mt-0.5 text-[10.5px] font-semibold tabular">
                    {ugx(row.appraised_value_ugx)}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <Dialog open={Boolean(refusing)} onOpenChange={(open) => !open && setRefusing(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{t("tradeIn.reject")}</DialogTitle>
            <DialogDescription>
              {refusing?.ticket_no} · {refusing?.device_model}
            </DialogDescription>
          </DialogHeader>
          <Label className="block">
            <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
              {t("tradeIn.rejectReason")}
            </span>
            <Input value={reason} onChange={(e) => setReason(e.target.value)} className="h-10" />
          </Label>
          <Button
            variant="destructive"
            className="w-full"
            disabled={busy || reason.trim().length < 5}
            onClick={() => void refuse()}
          >
            {t("tradeIn.reject")}
          </Button>
        </DialogContent>
      </Dialog>

      <TradeInSheet open={sheet} onOpenChange={setSheet} />
    </div>
  );
}
