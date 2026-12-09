"use client";

/**
 * Sync and crash diagnostics.
 *
 * The feed is grouped by severity (critical first) and can be narrowed to one
 * business or one app version, because "is this our bug or their phone?" is the
 * question support actually asks. Resolving is a one-way, audited action.
 */
import * as React from "react";
import { Activity, CheckCheck, Loader2 } from "lucide-react";
import { Section } from "@/components/shared/section";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/shared/bits";
import { useI18n } from "@/lib/i18n/provider";
import { useFormat } from "@/lib/i18n/format";
import {  } from "@/lib/format";
import { healthBreakdown } from "@/lib/control/metrics";
import { resolveHealth } from "@/lib/control/repository";
import type { HealthSeverity } from "@/types/domain";
import type { ControlData } from "./control-screen";
import { SEVERITY_KEY, SEVERITY_TONE } from "./labels";

type SeverityFilter = HealthSeverity | "all";

export function HealthTab({ data, reload }: { data: ControlData; reload: (o?: { silent?: boolean }) => Promise<void> }) {
  const { t } = useI18n();
  const fmt = useFormat();
  const [severity, setSeverity] = React.useState<SeverityFilter>("all");
  const [businessId, setBusinessId] = React.useState("all");
  const [showResolved, setShowResolved] = React.useState(false);
  const [busy, setBusy] = React.useState<string | null>(null);

  const rows = React.useMemo(
    () =>
      data.health
        .filter((row) => (showResolved ? true : !row.resolved_at))
        .filter((row) => (severity === "all" ? true : row.severity === severity))
        .filter((row) => (businessId === "all" ? true : row.business_id === businessId))
        .sort((a, b) => {
          if (a.severity !== b.severity) return a.severity === "critical" ? -1 : 1;
          return b.created_at.localeCompare(a.created_at);
        }),
    [data.health, severity, businessId, showResolved],
  );

  const breakdown = healthBreakdown(data.health);
  const versions = Array.from(new Set(data.health.map((row) => row.app_version ?? "unknown"))).sort();
  const open = data.health.filter((row) => !row.resolved_at).length;
  const critical = data.health.filter((row) => !row.resolved_at && row.severity === "critical").length;

  const resolve = async (logId: string) => {
    setBusy(logId);
    try {
      await resolveHealth([logId], t("control.resolvedByOperator"));
      await reload({ silent: true });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Stat label={t("control.healthOpen")} value={open} tone={open > 0 ? "warning" : "ok"} />
        <Stat label={t("control.healthCritical")} value={critical} tone={critical > 0 ? "danger" : "ok"} />
        <Stat label={t("control.healthVersionCount")} value={versions.length} />
        <Stat label={t("control.healthResolved")} value={data.health.length - open} />
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {(["all", "critical", "warning"] as SeverityFilter[]).map((value) => {
          const active = severity === value;
          return (
            <button
              key={value}
              type="button"
              onClick={() => setSeverity(value)}
              className={[
                "rounded-md border px-2 py-1 text-[11px] font-bold",
                active ? "border-brand bg-brand-soft text-brand-ink" : "border-border bg-card text-muted-foreground hover:text-foreground",
              ].join(" ")}
            >
              {value === "all" ? t("control.filterAll") : t(SEVERITY_KEY[value])}
            </button>
          );
        })}
        <select
          value={businessId}
          onChange={(event) => setBusinessId(event.target.value)}
          className="h-8 rounded-md border bg-card px-2 text-[11px] font-semibold"
          aria-label={t("control.filterBusiness")}
        >
          <option value="all">{t("control.allBusinesses")}</option>
          {data.tenants.map((tenant) => (
            <option key={tenant.business_id} value={tenant.business_id}>
              {tenant.name}
            </option>
          ))}
        </select>
        <label className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-muted-foreground">
          <input
            type="checkbox"
            checked={showResolved}
            onChange={(event) => setShowResolved(event.target.checked)}
            className="size-3.5 accent-[var(--brand)]"
          />
          {t("control.showResolved")}
        </label>
        <span className="ml-auto text-[10.5px] font-semibold text-muted-foreground">
          {t("control.resultCount", { n: rows.length, total: data.health.length })}
        </span>
      </div>

      <Section title={t("control.healthByVersion")} padded={false}>
        <ul className="divide-y">
          {breakdown.map((row) => (
            <li key={`${row.severity}-${row.app_version}`} className="flex items-center gap-2 px-3.5 py-2 text-[11.5px]">
              <Badge variant={SEVERITY_TONE[row.severity]} size="sm">{t(SEVERITY_KEY[row.severity])}</Badge>
              <span className="font-mono text-[11px] font-bold">v{row.app_version}</span>
              <span className="text-muted-foreground">{t("control.healthCounts", { open: row.open_count, total: row.occurrences })}</span>
              <span className="ml-auto text-[10px] text-muted-foreground">{fmt.ago(row.last_seen_at)}</span>
            </li>
          ))}
        </ul>
      </Section>

      {rows.length === 0 ? (
        <EmptyState icon={Activity} title={t("control.healthEmpty")} description={t("control.healthEmptyBody")} />
      ) : (
        <Section title={t("control.healthFeed")} padded={false}>
          <ul className="divide-y">
            {rows.map((row) => (
              <li key={row.log_id} className="flex items-start gap-2 px-3.5 py-2.5">
                <Badge variant={SEVERITY_TONE[row.severity]} size="sm" className="mt-0.5 shrink-0">
                  {t(SEVERITY_KEY[row.severity])}
                </Badge>
                <div className="min-w-0 flex-1">
                  <p className="break-words text-[12px] font-semibold leading-snug">{row.error_summary}</p>
                  <p className="mt-0.5 text-[10px] text-muted-foreground">
                    {row.business_name} · v{row.app_version ?? "?"} · {fmt.dateTime(row.created_at)}
                    {row.device_id ? ` · ${row.device_id}` : ""}
                  </p>
                  {row.resolved_at ? (
                    <p className="mt-0.5 text-[10px] font-semibold text-success">
                      {t("control.resolvedAt", { when: fmt.dateTime(row.resolved_at) })}
                      {row.resolution_note ? ` · ${row.resolution_note}` : ""}
                    </p>
                  ) : null}
                </div>
                {row.resolved_at ? (
                  <CheckCheck className="mt-1 size-3.5 shrink-0 text-success" />
                ) : (
                  <Button
                    variant="outline"
                    size="sm"
                    className="shrink-0"
                    disabled={busy !== null}
                    onClick={() => void resolve(row.log_id)}
                  >
                    {busy === row.log_id ? <Loader2 className="animate-spin" /> : <CheckCheck />}
                    {t("control.markResolved")}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </Section>
      )}
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: number; tone?: "ok" | "warning" | "danger" }) {
  return (
    <div className="hax-card px-3 py-2">
      <div
        className={[
          "font-display text-[20px] font-bold leading-none tabular-nums",
          tone === "danger" ? "text-destructive" : tone === "warning" ? "text-warning" : "text-foreground",
        ].join(" ")}
      >
        {value}
      </div>
      <div className="mt-1 text-[9.5px] font-bold uppercase tracking-[0.08em] text-muted-foreground">{label}</div>
    </div>
  );
}
