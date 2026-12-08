"use client";

/**
 * Module 4a — the Capital Readiness Score and the working-capital offer.
 *
 * This is the screen that decides whether a shop can borrow, so every number
 * is showable to the person holding the phone: the score breaks into five
 * weighted parts with the raw metric beside each one, and the offer card
 * prints the exact rule that produced the amount. No black box, no "apply
 * now" button that signs anything.
 */

import * as React from "react";
import { BadgeCheck, Banknote, Info } from "lucide-react";
import { useI18n } from "@/lib/i18n/provider";
import { ugx } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Progress } from "@/components/ui/progress";
import { Badge } from "@/components/ui/badge";
import { Section } from "@/components/shared/section";
import type { ScoreKey } from "@/lib/growth/score";
import type { GrowthData } from "./use-growth-data";

const TONE: Record<GrowthData["score"]["band"], { ring: string; text: string; badge: "danger" | "warning" | "info" | "success" }> = {
  building: { ring: "text-destructive", text: "text-destructive", badge: "danger" },
  fair: { ring: "text-warning", text: "text-warning", badge: "warning" },
  good: { ring: "text-info", text: "text-info", badge: "info" },
  strong: { ring: "text-success", text: "text-success", badge: "success" },
};

/** A 96px ring that fills clockwise. Cheap enough for a 2G phone. */
function ScoreRing({ value, className }: { value: number; className?: string }) {
  const r = 40;
  const c = 2 * Math.PI * r;
  const filled = (Math.min(100, Math.max(0, value)) / 100) * c;
  return (
    <svg viewBox="0 0 96 96" className="size-24 shrink-0 -rotate-90" aria-hidden>
      <circle cx="48" cy="48" r={r} fill="none" strokeWidth="9" className="stroke-muted" />
      <circle
        cx="48"
        cy="48"
        r={r}
        fill="none"
        strokeWidth="9"
        strokeLinecap="round"
        strokeDasharray={`${filled} ${c}`}
        className={cn("stroke-current transition-[stroke-dasharray] duration-700", className)}
      />
    </svg>
  );
}

export function CapitalTab({ data }: { data: GrowthData }) {
  const { t } = useI18n();
  const { score, offer } = data;
  const tone = TONE[score.band];

  const labels: Record<ScoreKey, string> = {
    consistency: t("growth.consistency"),
    momo: t("growth.momo"),
    turnover: t("growth.turnover"),
    repayment: t("growth.repayment"),
    tenure: t("growth.tenure"),
  };

  const bandHint = {
    building: t("growth.bandBuildingHint"),
    fair: t("growth.bandFairHint"),
    good: t("growth.bandGoodHint"),
    strong: t("growth.bandStrongHint"),
  }[score.band];

  const bandName = {
    building: t("growth.bandBuilding"),
    fair: t("growth.bandFair"),
    good: t("growth.bandGood"),
    strong: t("growth.bandStrong"),
  }[score.band];

  const steps: Record<ScoreKey, string> = {
    consistency: t("growth.stepConsistency"),
    momo: t("growth.stepMomo"),
    turnover: t("growth.stepTurnover"),
    repayment: t("growth.stepRepayment"),
    tenure: t("growth.stepTenure"),
  };

  return (
    <div className="space-y-3">
      {/* ------------------------------------------------------------ score */}
      <section className="hax-card overflow-hidden">
        <div className="flex items-center gap-4 p-4">
          <div className="relative shrink-0">
            <ScoreRing value={score.total} className={tone.ring} />
            <div className="absolute inset-0 flex flex-col items-center justify-center">
              <span className={cn("font-display text-[30px] font-extrabold leading-none tabular", tone.text)}>
                {score.total}
              </span>
              <span className="mt-0.5 text-[9px] font-bold uppercase tracking-[0.1em] text-muted-foreground">
                {t("growth.scorePoints")}
              </span>
            </div>
          </div>
          <div className="min-w-0 flex-1">
            <h2 className="text-[11px] font-bold uppercase tracking-[0.09em] text-muted-foreground">
              {t("growth.scoreTitle")}
            </h2>
            <div className="mt-1 flex flex-wrap items-center gap-1.5">
              <Badge variant={tone.badge} size="lg">
                {bandName}
              </Badge>
              <span className="text-[11px] font-medium text-muted-foreground">
                {t("growth.scoreHint", { days: data.window.days })}
              </span>
            </div>
            <p className="mt-1.5 text-[12px] font-medium leading-snug">{bandHint}</p>
          </div>
        </div>

        {/* The four numbers a lender actually looks at. */}
        <dl className="grid grid-cols-2 divide-x divide-y border-t text-center">
          <Metric label={t("growth.metricMomo")} value={ugx(score.metrics.momoVolume)} />
          <Metric label={t("growth.metricRevenue")} value={ugx(score.metrics.monthlyRevenue)} />
          <Metric
            label={t("growth.metricTurn")}
            value={score.metrics.turnover.toFixed(1)}
          />
          <Metric
            label={t("growth.metricRepaid")}
            value={`${Math.round(score.metrics.repaymentRate * 100)}%`}
          />
        </dl>
      </section>

      {/* -------------------------------------------------------- breakdown */}
      <Section title={t("growth.breakdown")} action={t("growth.daysTraded", { days: score.metrics.daysTraded })}>
        <ul className="space-y-2.5">
          {score.components.map((c) => (
            <li key={c.key}>
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-[12.5px] font-semibold">{labels[c.key]}</span>
                <span className="shrink-0 text-[11px] font-bold tabular text-muted-foreground">
                  {c.score}
                  <span className="text-[9px]">/100</span>
                </span>
              </div>
              <Progress
                value={c.score}
                className="mt-1 h-1.5"
                tone={c.score >= 70 ? "success" : c.score >= 45 ? "warning" : "danger"}
              />
              <div className="mt-1 flex items-start justify-between gap-2">
                <p className="text-[10.5px] leading-snug text-muted-foreground">{c.detail}</p>
                <span className="shrink-0 text-[9px] font-bold uppercase tracking-wide text-muted-foreground/70">
                  {t("growth.weight", { pct: Math.round(c.weight * 100) })}
                </span>
              </div>
            </li>
          ))}
        </ul>
      </Section>

      {/* ------------------------------------------------------------ offer */}
      <section
        className={cn(
          "overflow-hidden rounded-[var(--radius)] border",
          offer.eligible ? "border-brand/40 bg-brand/[0.07]" : "border-dashed bg-muted/40",
        )}
      >
        <header className="flex items-center gap-2 border-b border-brand/20 px-3.5 py-2.5">
          <Banknote className="size-4 text-[#7a5300] dark:text-brand" />
          <h2 className="font-display text-[13px] font-bold tracking-tight">{t("growth.offerTitle")}</h2>
          {offer.eligible && <Badge variant="brand" size="sm" className="ml-auto">{offer.provider}</Badge>}
        </header>

        {offer.eligible ? (
          <div className="p-3.5">
            <p className="text-[10px] font-bold uppercase tracking-[0.1em] text-muted-foreground">
              {t("growth.offerEligibleLabel")}
            </p>
            <p className="font-display text-[26px] font-extrabold leading-none tabular text-[#7a5300] dark:text-brand">
              {ugx(offer.amount)}
            </p>
            <p className="mt-1 text-[12px] font-semibold">{offer.purpose}</p>
            <p className="text-[11px] font-medium text-muted-foreground">
              {t("growth.offerProvider", { provider: offer.provider })}
            </p>

            <dl className="mt-3 grid grid-cols-3 gap-2">
              <Term label={t("growth.offerRate")} value={t("growth.offerRateValue", { rate: offer.monthlyRatePct })} />
              <Term label={t("growth.offerWeekly")} value={ugx(offer.weeklyInstalment)} />
              <Term label={t("growth.offerTotal")} value={ugx(offer.totalRepayable)} />
            </dl>

            <p className="mt-2 text-[10.5px] font-medium text-muted-foreground">
              {t("growth.offerTermValue", { weeks: offer.termWeeks })} ·{" "}
              {t("growth.offerInterest")}: {ugx(offer.interest)}
            </p>
            <p className="mt-1 inline-flex items-center gap-1 text-[10.5px] font-semibold text-success">
              <BadgeCheck className="size-3.5" />
              {t("growth.offerFree")}
            </p>

            <div className="mt-3 rounded-lg border bg-card/70 p-2.5">
              <p className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-[0.08em] text-muted-foreground">
                <Info className="size-3" />
                {t("growth.offerBasis")}
              </p>
              <p className="mt-0.5 text-[11.5px] font-medium leading-snug">{offer.basis}</p>
            </div>

            <p className="mt-2.5 text-[10.5px] leading-snug text-muted-foreground">{t("growth.offerApply")}</p>
          </div>
        ) : (
          <div className="p-4">
            <p className="text-[14px] font-bold">{t("growth.offerBlocked")}</p>
            <p className="mt-0.5 text-[11.5px] font-medium text-muted-foreground">
              {t("growth.offerBlockedHint")}
            </p>
            <p className="mt-2 text-[10.5px] leading-snug text-muted-foreground">{t("growth.offerProtect")}</p>
          </div>
        )}
      </section>

      {/* -------------------------------------------------------- next steps */}
      <Section title={t("growth.nextSteps")}>
        <ol className="space-y-2">
          {data.steps.map((key, i) => (
            <li key={key} className="flex items-start gap-2">
              <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-brand/15 text-[10px] font-extrabold text-[#7a5300] dark:text-brand">
                {i + 1}
              </span>
              <div className="min-w-0">
                <p className="text-[12px] font-semibold leading-tight">{labels[key]}</p>
                <p className="text-[11px] leading-snug text-muted-foreground">{steps[key]}</p>
              </div>
            </li>
          ))}
        </ol>
      </Section>
    </div>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="px-2 py-2">
      <dt className="text-[9px] font-bold uppercase leading-tight tracking-[0.07em] text-muted-foreground">
        {label}
      </dt>
      <dd className="mt-0.5 truncate text-[13px] font-bold tabular">{value}</dd>
    </div>
  );
}

function Term({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border bg-card/70 px-2 py-1.5">
      <dt className="text-[9px] font-bold uppercase leading-tight tracking-[0.06em] text-muted-foreground">
        {label}
      </dt>
      <dd className="mt-0.5 text-[11.5px] font-bold leading-tight tabular">{value}</dd>
    </div>
  );
}
