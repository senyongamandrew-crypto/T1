"use client";

/**
 * The profit board: one card, two doors.
 *
 * The left column is what customers paid; the right is what the kitchen and the
 * bar bought. Every figure is computed from the rows in the database for the
 * chosen window (`lib/ledgers/pnl.ts`) — nothing here is stored, estimated or
 * hard-coded, so a purchase typed in at 11pm is in the gross profit before the
 * owner closes the screen.
 *
 * It is deliberately the same component in Ledgers and Growth: two places that
 * showed two different profit numbers would be worse than showing none.
 */
import * as React from "react";
import { ArrowDownRight, ArrowUpRight, Scale } from "lucide-react";
import { useI18n } from "@/lib/i18n/provider";
import { ugx } from "@/lib/format";
import { cn } from "@/lib/utils";
import { PNL_PERIODS, type PnlPeriod, type PnlSummary } from "@/lib/ledgers/pnl";

const PERIOD_LABEL: Record<PnlPeriod, "pnl.today" | "pnl.week" | "pnl.month"> = {
  today: "pnl.today",
  week: "pnl.week",
  month: "pnl.month",
};

export function ProfitPanel({
  pnl,
  className,
}: {
  /** One statement per window, already computed from live rows. */
  pnl: Record<PnlPeriod, PnlSummary>;
  className?: string;
}) {
  const { t } = useI18n();
  const [period, setPeriod] = React.useState<PnlPeriod>("today");
  const statement = pnl[period];

  return (
    <section className={cn("hax-card overflow-hidden", className)}>
      <div className="flex items-start justify-between gap-2 border-b px-3 py-2.5">
        <div className="min-w-0">
          <h3 className="flex items-center gap-1.5 font-display text-[13px] font-bold">
            <Scale className="size-3.5 text-muted-foreground" aria-hidden />
            {t("pnl.title")}
          </h3>
          <p className="mt-0.5 text-[10px] leading-snug text-muted-foreground">{t("pnl.hint")}</p>
        </div>
        <div
          className="flex shrink-0 gap-0.5 rounded-lg border bg-muted/40 p-0.5"
          role="group"
          aria-label={t("pnl.title")}
        >
          {PNL_PERIODS.map((key) => (
            <button
              key={key}
              type="button"
              onClick={() => setPeriod(key)}
              aria-pressed={period === key}
              className={cn(
                "h-7 rounded-md px-2 text-[10.5px] font-semibold transition-colors",
                period === key ? "bg-foreground text-background shadow-sm" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {t(PERIOD_LABEL[key])}
            </button>
          ))}
        </div>
      </div>

      <dl className="divide-y text-[12px]">
        <Row
          label={t("pnl.revenue")}
          hint={t("pnl.salesCount", { count: statement.salesCount })}
          value={statement.revenue}
          tone="success"
          icon={<ArrowUpRight className="size-3.5" aria-hidden />}
        />
        <Row
          label={t("pnl.cogs")}
          hint={t("pnl.cogsCount", { count: statement.cogsCount })}
          value={statement.cogs}
          negative
          tone="warning"
          icon={<ArrowDownRight className="size-3.5" aria-hidden />}
        />
        <Row
          label={t("pnl.gross")}
          hint={
            statement.grossMarginPct === null
              ? t("pnl.noSales")
              : t("pnl.margin", { pct: statement.grossMarginPct })
          }
          value={statement.grossProfit}
          strong
        />
        <Row
          label={t("pnl.operating")}
          hint={t("pnl.operatingCount", { count: statement.operatingCount })}
          value={statement.operating}
          negative
        />
        <div className="flex items-end justify-between gap-3 bg-muted/40 px-3 py-2.5">
          <div className="min-w-0">
            <p className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">{t("pnl.net")}</p>
            <p className="mt-0.5 text-[9.5px] leading-snug text-muted-foreground">{t("pnl.note")}</p>
          </div>
          <p
            className={cn(
              "shrink-0 font-display text-[18px] font-bold tabular",
              statement.netProfit < 0 ? "text-destructive" : "text-foreground",
            )}
          >
            {ugx(statement.netProfit)}
          </p>
        </div>
      </dl>
    </section>
  );
}

function Row({
  label,
  hint,
  value,
  tone,
  strong,
  negative,
  icon,
}: {
  label: string;
  hint: string;
  value: number;
  tone?: "success" | "warning";
  strong?: boolean;
  /** A cost: printed with a minus in front of the figure, never as UGX -300,000. */
  negative?: boolean;
  icon?: React.ReactNode;
}) {
  return (
    <div className={cn("flex items-baseline justify-between gap-3 px-3 py-2", strong && "bg-muted/20")}>
      <dt className="min-w-0">
        <span className={cn("flex items-center gap-1 text-[12px]", strong ? "font-bold" : "font-semibold")}>
          {icon}
          {label}
        </span>
        <span className="mt-0.5 block truncate text-[9.5px] text-muted-foreground">{hint}</span>
      </dt>
      <dd
        className={cn(
          "shrink-0 text-[12.5px] tabular",
          strong ? "font-bold" : "font-semibold",
          tone === "success" && "text-success",
          tone === "warning" && "text-warning",
          value < 0 && !tone && "text-destructive",
        )}
      >
        {negative ? "−" : ""}
        {ugx(Math.abs(value))}
      </dd>
    </div>
  );
}
