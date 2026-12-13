"use client";

/**
 * Module 4b — URA compliance centre.
 *
 * Three questions a shop owner actually asks, in this order:
 *   1. Am I VAT-registered, and what would change if I were?
 *   2. What do I owe this month, and how much must I keep aside?
 *   3. Which receipts has URA not seen yet?
 *
 * Everything is an estimate from records the shop already made — the panel says
 * so in the header rather than pretending to be a tax return. The only writes
 * are the VAT switch (Owner only), pushing a receipt back through the device
 * queue, and they both land in the audit log.
 */

import * as React from "react";
import { toast } from "sonner";
import {
  CheckCircle2,
  CircleAlert,
  CloudUpload,
  FileCheck2,
  ReceiptText,
  RefreshCw,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import { useI18n } from "@/lib/i18n/provider";
import { useFormat } from "@/lib/i18n/format";
import { useSession } from "@/components/providers/session-provider";
import { ugx } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Section } from "@/components/shared/section";
import { setVatRegistration, submitToEfris, GrowthError } from "@/lib/db/growth";
import { presumptiveBand, type VatClass } from "@/lib/growth/tax";
import type { EfrisStatus } from "@/lib/domain";
import type { GrowthData } from "./use-growth-data";
import { TaxReportPanel } from "./tax-report-panel";
import { TaxRulesPanel } from "./tax-rules-panel";

const EFRIS_TONE: Record<EfrisStatus, "success" | "warning" | "danger" | "muted"> = {
  accepted: "success",
  submitted: "warning",
  pending: "muted",
  rejected: "danger",
  not_required: "muted",
};

const CLASS_TONE: Record<VatClass, string> = {
  standard: "bg-brand",
  zero_rated: "bg-info",
  exempt: "bg-muted-foreground/40",
};

export function TaxTab({ data }: { data: GrowthData }) {
  const { t } = useI18n();
  const fmt = useFormat();
  const { branch, staff, role, can } = useSession();
  const [busy, setBusy] = React.useState<string | null>(null);

  const canSwitchVat = can("settings.manage");
  const canSubmit = can("efris.submit");

  async function toggleVat(next: boolean) {
    if (!branch || !staff) return;
    setBusy("vat");
    try {
      await setVatRegistration({
        ctx: {
          business_id: data.business?.id ?? "",
          branch_id: branch.id,
          staff: { id: staff.id, full_name: staff.full_name },
          role,
        },
        registered: next,
        reason: "Changed from the Growth → URA centre",
      });
      toast.success(next ? t("growth.vatOn") : t("growth.vatOff"));
    } catch (err) {
      toast.error(err instanceof GrowthError ? err.message : "Could not change VAT status.");
    } finally {
      setBusy(null);
    }
  }

  async function pushEfris(recordId: string) {
    const row = data.efrisQueue.find((r) => r.record.id === recordId)?.record;
    if (!row || !branch || !staff) return;
    setBusy(recordId);
    try {
      await submitToEfris({
        ctx: {
          business_id: data.business?.id ?? "",
          branch_id: branch.id,
          staff: { id: staff.id, full_name: staff.full_name },
          role,
        },
        record: row,
      });
      toast.success(t("growth.efrisSent"), { description: row.invoice_no ?? row.id });
    } catch (err) {
      toast.error(err instanceof GrowthError ? err.message : t("err.receiptQueue"));
    } finally {
      setBusy(null);
    }
  }

  const { tax, vatSplit, efris } = data;
  const buckets = vatSplit.buckets;
  const band = presumptiveBand(tax.annualisedTurnover);
  const bandNote = tax.vatRegistered
    ? tax.vatThresholdReached
      ? t("growth.taxRegistered")
      : ""
    : band.next
      ? t("growth.nextBand", { turnover: ugx(band.next.upTo), tax: ugx(band.next.tax) })
      : t("growth.topBand");

  const classLabel: Record<VatClass, string> = {
    standard: t("growth.vatStandard"),
    zero_rated: t("growth.vatZero"),
    exempt: t("growth.vatExempt"),
  };

  return (
    <div className="space-y-3">
      {/* ------------------------------------------- the tax ledger, by period */}
      <TaxReportPanel data={data} />

      {/* ------------------------------------------------------- VAT status */}
      <section className="hax-card p-3.5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="font-display text-[15px] font-bold leading-tight">{t("growth.taxTitle")}</h2>
            <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">{t("growth.taxHint")}</p>
          </div>
          <Badge variant={tax.vatRegistered ? "brand" : "muted"} size="lg" className="shrink-0">
            {tax.vatRegistered ? t("growth.vatOn") : t("growth.vatOff")}
          </Badge>
        </div>

        <div className="mt-3 flex items-center justify-between gap-3 rounded-lg border bg-muted/40 p-2.5">
          <div className="min-w-0">
            <p className="text-[12px] font-bold">{t("growth.vatToggle")}</p>
            <p className="text-[10.5px] leading-snug text-muted-foreground">
              {canSwitchVat ? t("growth.vatToggleHint") : t("growth.hiddenForRole")}
            </p>
          </div>
          <Switch
            checked={tax.vatRegistered}
            onCheckedChange={toggleVat}
            disabled={!canSwitchVat || busy === "vat"}
            aria-label={t("growth.vatToggle")}
          />
        </div>

        <p className="mt-2 text-[11px] font-medium leading-snug">
          {tax.vatRegistered ? t("growth.taxRegistered") : t("growth.taxPresumptive")}
        </p>
        <p className="mt-0.5 text-[10.5px] text-muted-foreground">
          {t("growth.period")}: {data.taxWindow.label} ·{" "}
          {t("growth.annualised", { amount: ugx(tax.annualisedTurnover) })}
        </p>
      </section>

      {/* ------------------------------------------------- VAT split by rate */}
      <Section title={`${t("growth.taxableTurnover")} · ${ugx(vatSplit.gross)}`}>
        <ul className="space-y-2">
          {buckets.map((b) => {
            const share = vatSplit.gross > 0 ? (b.gross / vatSplit.gross) * 100 : 0;
            return (
              <li key={b.vat_class}>
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-[12px] font-semibold">{classLabel[b.vat_class]}</span>
                  <span className="shrink-0 text-[12px] font-bold tabular">{ugx(b.gross)}</span>
                </div>
                <div className="mt-1 flex items-center gap-2">
                  <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
                    <div
                      className={cn("h-full rounded-full", CLASS_TONE[b.vat_class])}
                      style={{ width: `${share}%` }}
                    />
                  </div>
                  <span className="w-9 shrink-0 text-right text-[10px] font-bold tabular text-muted-foreground">
                    {Math.round(share)}%
                  </span>
                </div>
                <p className="mt-0.5 text-[10px] text-muted-foreground">
                  {b.vat_class === "exempt"
                    ? t("growth.vatExempt")
                    : `${t("growth.outputVat")}: ${ugx(b.vat)}`}
                </p>
              </li>
            );
          })}
        </ul>
        {buckets[1].gross === 0 && (
          <p className="mt-2 text-[10.5px] italic text-muted-foreground">{t("growth.vatNoZero")}</p>
        )}
      </Section>

      {/* ------------------------------------------------------ what is due */}
      <section className="hax-card overflow-hidden">
        <header className="flex items-center gap-2 border-b px-3.5 py-2.5">
          <ReceiptText className="size-4 text-muted-foreground" />
          <h2 className="font-display text-[13px] font-bold tracking-tight">
            {tax.vatRegistered ? t("growth.netVat") : t("growth.presumptive")}
          </h2>
        </header>
        <div className="p-3.5">
          <p className="font-display text-[28px] font-extrabold leading-none tabular">
            {ugx(tax.vatRegistered ? tax.netVat : tax.presumptive)}
          </p>
          <p className="mt-1 text-[11px] font-medium text-muted-foreground">{tax.note}</p>

          <dl className="mt-3 grid grid-cols-2 gap-2 text-[11px]">
            <Row label={t("growth.outputVat")} value={ugx(tax.outputVat)} />
            {tax.vatRegistered ? (
              <Row label={t("growth.inputVat")} value={`− ${ugx(tax.inputVat)}`} tone="success" />
            ) : (
              <Row label={t("growth.taxableTurnover")} value={ugx(tax.turnover)} />
            )}
          </dl>
          {tax.vatRegistered && (
            <p className="mt-1 text-[10px] text-muted-foreground">{t("growth.inputVatNote")}</p>
          )}

          <div className="mt-3 flex items-center justify-between gap-3 rounded-lg bg-brand-soft px-3 py-2">
            <span className="text-[11px] font-bold uppercase tracking-[0.06em] text-brand-ink">
              {t("growth.payableNow")}
            </span>
            <span className="text-[16px] font-extrabold tabular text-brand-ink">
              {ugx(tax.payableNow)}
            </span>
          </div>

          <p className="mt-2 text-[10.5px] leading-snug text-muted-foreground">{bandNote}</p>
        </div>
      </section>

      {/* ------------------------------------------------------------ EFRIS */}
      <Section
        title={t("growth.efrisTitle")}
        action={t("growth.efrisAcceptance", { pct: Math.round(efris.acceptanceRate * 100) })}
      >
        <div className="mb-2 flex items-center gap-1.5 text-[10.5px] font-semibold text-muted-foreground">
          <CloudUpload className="size-3.5" />
          {t("growth.efrisDevice")}: {data.business?.efris_device_id ?? "—"}
        </div>

        <div className="grid grid-cols-3 gap-1.5">
          <Count label={t("growth.efrisPending")} value={efris.pending + efris.submitted} tone="warning" />
          <Count label={t("growth.efrisAccepted")} value={efris.accepted} tone="success" />
          <Count label={t("growth.efrisRejected")} value={efris.rejected} tone="danger" />
        </div>

        {efris.vatQueued > 0 && (
          <p className="mt-2 text-[10.5px] font-semibold text-warning">
            {t("growth.efrisStuck", { amount: ugx(efris.vatQueued) })}
          </p>
        )}

        <ul className="mt-2 divide-y">
          {data.efrisQueue.map(({ record, sale }) => {
            const canRetry = canSubmit && record.status !== "accepted";
            return (
              <li key={record.id} className="flex items-start gap-2 py-2 first:pt-0">
                <StatusIcon status={record.status} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="truncate text-[11.5px] font-bold">
                      {record.invoice_no ?? record.id}
                    </span>
                    <span className="shrink-0 text-[11px] font-bold tabular">{ugx(record.total)}</span>
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[10px] text-muted-foreground">
                    <Badge variant={EFRIS_TONE[record.status]} size="sm">
                      {record.status}
                    </Badge>
                    <span>{sale ? sale.receipt_no : record.sale_id}</span>
                    <span>·</span>
                    <span>{record.submitted_at ? fmt.date(record.submitted_at) : "—"}</span>
                    <span>·</span>
                    <span>{t("growth.outputVat")} {ugx(record.vat_amount)}</span>
                  </div>
                  {record.rejection_reason && (
                    <p className="mt-1 rounded bg-destructive/10 px-1.5 py-1 text-[10px] font-medium leading-snug text-destructive">
                      {t("growth.efrisReason")}: {record.rejection_reason}
                    </p>
                  )}
                </div>
                {canRetry && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-8 shrink-0 gap-1 px-2"
                    disabled={busy === record.id}
                    onClick={() => pushEfris(record.id)}
                  >
                    <RefreshCw className={cn("size-3", busy === record.id && "animate-spin")} />
                    {record.status === "rejected" ? t("growth.efrisRetry") : t("growth.efrisSubmit")}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>

        {data.efrisQueue.length === 0 && (
          <p className="text-[11px] text-muted-foreground">{t("growth.efrisEmpty")}</p>
        )}
        <p className="mt-2 text-[10px] leading-snug text-muted-foreground">{t("growth.efrisNote")}</p>
      </Section>

      {/* ---------------------------------------------------- rules (config) */}
      <TaxRulesPanel data={data} />

      {/* --------------------------------------------------------- calendar */}
      <Section title={t("growth.calendar")}>
        <ul className="space-y-1.5">
          {data.obligations.slice(0, 4).map((o) => (
            <li key={o.id} className="flex items-center justify-between gap-2 text-[11.5px]">
              <div className="flex min-w-0 items-center gap-1.5">
                <ShieldCheck className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="truncate font-semibold">{o.label}</span>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <span className="text-[10px] text-muted-foreground">
                  {t("growth.dueOn", { date: fmt.date(o.due_date) })}
                </span>
                <span className="font-bold tabular">{ugx(o.amount_due)}</span>
              </div>
            </li>
          ))}
        </ul>
        {data.obligations.length === 0 && (
          <p className="text-[11px] text-muted-foreground">{t("growth.noCalendar")}</p>
        )}
      </Section>
    </div>
  );
}

function Row({ label, value, tone }: { label: string; value: string; tone?: "success" }) {
  return (
    <div className="rounded-lg border bg-card/60 px-2 py-1.5">
      <dt className="text-[9px] font-bold uppercase tracking-[0.06em] text-muted-foreground">{label}</dt>
      <dd className={cn("mt-0.5 font-bold tabular", tone === "success" && "text-success")}>{value}</dd>
    </div>
  );
}

function Count({ label, value, tone }: { label: string; value: number; tone: "success" | "warning" | "danger" }) {
  const color = {
    success: "text-success",
    warning: "text-warning",
    danger: "text-destructive",
  }[tone];
  return (
    <div className="rounded-lg border bg-card/60 px-1.5 py-1.5 text-center">
      <p className={cn("text-[17px] font-extrabold leading-none tabular", color)}>{value}</p>
      <p className="mt-0.5 text-[9px] font-bold uppercase leading-tight tracking-[0.05em] text-muted-foreground">
        {label}
      </p>
    </div>
  );
}

function StatusIcon({ status }: { status: EfrisStatus }) {
  const Icon =
    status === "accepted"
      ? CheckCircle2
      : status === "rejected"
        ? XCircle
        : status === "submitted"
          ? FileCheck2
          : CircleAlert;
  const color = {
    accepted: "text-success",
    rejected: "text-destructive",
    submitted: "text-warning",
    pending: "text-muted-foreground",
    not_required: "text-muted-foreground",
  }[status];
  return <Icon className={cn("mt-0.5 size-4 shrink-0", color)} />;
}
