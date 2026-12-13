"use client";

/**
 * The tax report — what the shop collected, what it can reclaim, and what it must
 * pay, for any window the owner picks.
 *
 * The figures come from the tax ledger (`tax_postings`), not from re-reading the
 * sales table: what is on screen is exactly what was posted at the till and in the
 * purchase ledger, so a return and a receipt can never disagree. Refunds arrive as
 * negative postings and are shown both separately and netted.
 *
 * Exporting is Owner-only (`tax.export`). Reading the report is not: a manager can
 * see the numbers, the file is the thing that leaves the building.
 */
import * as React from "react";
import { toast } from "sonner";
import { CalendarRange, Download, Printer } from "lucide-react";
import { useI18n } from "@/lib/i18n/provider";
import { useSession } from "@/components/providers/session-provider";
import { ugx } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { Section } from "@/components/shared/section";
import { monthKey, periodRange, summarisePostings, toDay } from "@/lib/tax/engine";
import { taxClassLabel, type TaxReportMeta } from "@/lib/tax/report";
import { downloadTaxCsv, printTaxReport } from "@/lib/tax/print";
import type { GrowthData } from "./use-growth-data";

type Preset = "day" | "week" | "month" | "quarter" | "custom";

const PRESETS: { id: Preset; label: string }[] = [
  { id: "day", label: "Today" },
  { id: "week", label: "This week" },
  { id: "month", label: "This month" },
  { id: "quarter", label: "This quarter" },
  { id: "custom", label: "Custom" },
];

const dayInput = (date: Date) => toDay(date) ?? "";

export function TaxReportPanel({ data }: { data: GrowthData }) {
  const { t } = useI18n();
  const { staff, role, can } = useSession();
  const [preset, setPreset] = React.useState<Preset>("month");
  const [anchor, setAnchor] = React.useState(dayInput(new Date()));
  const [customFrom, setCustomFrom] = React.useState(dayInput(new Date()));
  const [customTo, setCustomTo] = React.useState(dayInput(new Date()));

  const canExport = can("tax.export");

  const range = React.useMemo(() => {
    if (preset === "custom") {
      const from = new Date(`${customFrom}T00:00:00`);
      const to = new Date(`${customTo}T23:59:59.999`);
      return Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())
        ? periodRange("month", new Date())
        : { from, to };
    }
    const at = new Date(`${anchor}T12:00:00`);
    return periodRange(preset, Number.isNaN(at.getTime()) ? new Date() : at);
  }, [preset, anchor, customFrom, customTo]);

  // Pure: the postings were loaded with the rest of the growth data, so changing
  // the window is instant even on a phone with 20,000 rows.
  const summary = React.useMemo(
    () => summarisePostings(data.taxPostings, range),
    [data.taxPostings, range],
  );

  const periodLabel = React.useMemo(() => {
    const fmt = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" });
    if (preset === "day") return fmt.format(range.from);
    if (preset === "month")
      return new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric" }).format(range.from);
    return `${fmt.format(range.from)} – ${fmt.format(range.to)}`;
  }, [preset, range]);

  const meta: TaxReportMeta = {
    business_name: data.business?.name ?? "Hax",
    period_label: periodLabel,
    from: dayInput(range.from),
    to: dayInput(range.to),
    generated_at: new Date().toISOString(),
    generated_by: staff?.full_name ?? String(role),
  };

  function exportCsv() {
    if (!canExport) {
      toast.error(t("tax.exportDenied"));
      return;
    }
    const key = preset === "custom" ? `${meta.from}_${meta.to}` : monthKey(range.from);
    if (downloadTaxCsv(meta, summary, key)) toast.success(t("tax.csvSaved"), { description: t("tax.csvSavedHint") });
    else toast.error(t("tax.csvFailed"));
  }

  function print() {
    if (!canExport) {
      toast.error(t("tax.exportDenied"));
      return;
    }
    if (!printTaxReport(meta, summary)) toast.error(t("tax.printBlocked"));
  }

  const line = (label: string, value: number, opts?: { strong?: boolean; negative?: boolean }) => (
    <div
      className={cn(
        "flex items-baseline justify-between gap-3 border-b py-1.5 last:border-b-0",
        opts?.strong && "border-b-2 border-foreground",
      )}
    >
      <span className={cn("text-[11.5px] leading-snug", opts?.strong ? "font-bold" : "text-muted-foreground")}>
        {label}
      </span>
      <span
        className={cn(
          "shrink-0 tabular",
          opts?.strong ? "text-[14px] font-extrabold" : "text-[12px] font-semibold",
          opts?.negative && "text-destructive",
        )}
      >
        {ugx(value)}
      </span>
    </div>
  );

  return (
    <Section title={t("tax.reportTitle")}>
      <div className="flex flex-wrap gap-1.5">
        {PRESETS.map((p) => (
          <button
            key={p.id}
            type="button"
            onClick={() => setPreset(p.id)}
            className={cn(
              "rounded-full border px-2.5 py-1 text-[11px] font-bold transition-colors",
              preset === p.id
                ? "border-foreground bg-foreground text-background"
                : "border-border bg-card text-muted-foreground hover:text-foreground",
            )}
          >
            {p.label}
          </button>
        ))}
      </div>

      <div className="mt-2 grid grid-cols-2 gap-2">
        {preset === "custom" ? (
          <>
            <label className="block">
              <Label className="text-[10px] uppercase tracking-wide">{t("tax.from")}</Label>
              <Input
                type="date"
                value={customFrom}
                max={customTo}
                onChange={(e) => setCustomFrom(e.target.value)}
                className="h-10 text-[13px]"
              />
            </label>
            <label className="block">
              <Label className="text-[10px] uppercase tracking-wide">{t("tax.to")}</Label>
              <Input
                type="date"
                value={customTo}
                min={customFrom}
                onChange={(e) => setCustomTo(e.target.value)}
                className="h-10 text-[13px]"
              />
            </label>
          </>
        ) : (
          <label className="col-span-2 block">
            <Label className="flex items-center gap-1 text-[10px] uppercase tracking-wide">
              <CalendarRange className="size-3" /> {t("tax.anchor")}
            </Label>
            <Input
              type="date"
              value={anchor}
              onChange={(e) => setAnchor(e.target.value)}
              className="h-10 text-[13px]"
            />
          </label>
        )}
      </div>

      <p className="mt-2 text-[10.5px] font-semibold text-muted-foreground">
        {periodLabel} · {t("tax.builtFrom", { count: summary.postings })}
      </p>

      {/* By rate — the block an accountant reads first. */}
      <div className="mt-2 rounded-lg border">
        <div className="grid grid-cols-[1fr_auto_auto] gap-2 border-b bg-muted/40 px-2.5 py-1.5 text-[9.5px] font-bold uppercase tracking-wide text-muted-foreground">
          <span>{t("tax.rate")}</span>
          <span className="text-right">{t("tax.net")}</span>
          <span className="text-right">{t("tax.tax")}</span>
        </div>
        {summary.byRate.length === 0 ? (
          <p className="px-2.5 py-2 text-[11px] italic text-muted-foreground">{t("tax.noSales")}</p>
        ) : (
          summary.byRate.map((bucket) => (
            <div
              key={`${bucket.tax_class}-${bucket.rate}`}
              className="grid grid-cols-[1fr_auto_auto] gap-2 border-b px-2.5 py-1.5 last:border-b-0"
            >
              <span className="text-[11.5px] font-semibold">
                {taxClassLabel(bucket.tax_class)} · {bucket.rate}%
              </span>
              <span className="text-right text-[11.5px] tabular">{ugx(bucket.net)}</span>
              <span className="text-right text-[11.5px] font-bold tabular">{ugx(bucket.tax)}</span>
            </div>
          ))
        )}
      </div>

      <div className="mt-2">
        {line(t("tax.taxable"), summary.taxableNet)}
        {line(t("tax.zeroRated"), summary.zeroRatedNet)}
        {line(t("tax.exempt"), summary.exemptNet)}
        {line(t("tax.gross"), summary.grossSales)}
        {line(t("tax.output"), summary.outputTax)}
        {line(t("tax.refunds"), -summary.refunds, { negative: summary.refunds > 0 })}
        {line(t("tax.input"), -summary.inputTax, { negative: summary.inputTax > 0 })}
        {line(t("tax.netPayable"), summary.netPayable, { strong: true, negative: summary.netPayable < 0 })}
      </div>

      <p className="mt-1 text-[10px] leading-snug text-muted-foreground">
        {summary.netPayable < 0 ? t("tax.creditDue") : t("tax.payableHint")}
      </p>

      <div className="mt-2.5 flex gap-2">
        <Button variant="outline" size="sm" className="flex-1" onClick={exportCsv} disabled={!canExport}>
          <Download /> {t("tax.exportCsv")}
        </Button>
        <Button variant="outline" size="sm" className="flex-1" onClick={print} disabled={!canExport}>
          <Printer /> {t("tax.print")}
        </Button>
      </div>
      {!canExport && <p className="mt-1 text-[10px] italic text-muted-foreground">{t("tax.exportDenied")}</p>}
    </Section>
  );
}
