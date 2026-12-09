"use client";

/**
 * The founder's morning screen: six numbers, a short to-do, and the last things
 * the platform did. Everything is money-in-shillings and counts, because that is
 * what a founder can act on — no vanity charts.
 */
import * as React from "react";
import { AlertTriangle, ArrowRight, Banknote, Building2, CreditCard, Sparkles, Timer, WifiOff } from "lucide-react";
import { Section } from "@/components/shared/section";
import { Badge } from "@/components/ui/badge";
import { useI18n } from "@/lib/i18n/provider";
import { useFormat } from "@/lib/i18n/format";
import type { TranslationKey } from "@/lib/i18n";
import { ugx, ugxCompact } from "@/lib/format";
import { founderToDo, healthBreakdown } from "@/lib/control/metrics";
import type { ControlData } from "./control-screen";
import { actionLabel, SEVERITY_TONE } from "./labels";

export function OverviewTab({
  data,
  onOpenTab,
}: {
  data: ControlData;
  onOpenTab: (tab: "tenants" | "health" | "platform" | "agents" | "translations") => void;
}) {
  const { t } = useI18n();
  const fmt = useFormat();
  const { overview, actions, tenants, health } = data;
  const todo = founderToDo(overview);
  const versions = healthBreakdown(health).slice(0, 4);
  const expiring = tenants.filter((row) => row.status === "trialing").length;

  const metrics = [
    {
      id: "businesses",
      label: t("control.mBusinesses"),
      value: overview.businesses_total.toLocaleString("en-UG"),
      foot: t("control.mBusinessesFoot"),
      icon: <Building2 />,
      tab: "tenants" as const,
    },
    {
      id: "paid",
      label: t("control.mPaid"),
      value: overview.subscriptions_active.toLocaleString("en-UG"),
      foot: t("control.mPaidFoot", { pct: share(overview.subscriptions_active, overview.businesses_total) }),
      icon: <CreditCard />,
      tab: "tenants" as const,
    },
    {
      id: "trials",
      label: t("control.mTrials"),
      value: overview.trials_total.toLocaleString("en-UG"),
      foot: t("control.mTrialsFoot", { n: overview.trials_expiring_7d }),
      icon: <Timer />,
      tone: overview.trials_expiring_7d > 0 ? "warning" : undefined,
      tab: "tenants" as const,
    },
    {
      id: "risk",
      label: t("control.mAtRisk"),
      value: overview.accounts_at_risk.toLocaleString("en-UG"),
      foot: t("control.mAtRiskFoot", { n: overview.accounts_suspended }),
      icon: <AlertTriangle />,
      tone: overview.accounts_at_risk > 0 ? "danger" : undefined,
      tab: "tenants" as const,
    },
    {
      id: "mrr",
      label: t("control.mMrr"),
      value: ugxCompact(overview.mrr_ugx),
      foot: t("control.mMrrFoot", { amount: ugx(overview.mrr_ugx * 12) }),
      icon: <Banknote />,
      tab: "tenants" as const,
    },
    {
      id: "errors",
      label: t("control.mErrors"),
      value: overview.open_health_logs.toLocaleString("en-UG"),
      foot: t("control.mErrorsFoot", { n: overview.critical_health_logs, h: overview.health_24h }),
      icon: <WifiOff />,
      tone: overview.critical_health_logs > 0 ? "danger" : undefined,
      tab: "health" as const,
    },
  ];

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-6">
        {metrics.map((m) => (
          <button
            key={m.id}
            type="button"
            onClick={() => onOpenTab(m.tab)}
            className="hax-card group flex flex-col items-start gap-1 p-3 text-left transition-colors hover:border-brand/50"
          >
            <span className="flex w-full items-center justify-between text-muted-foreground">
              <span className="[&_svg]:size-3.5">{m.icon}</span>
              <ArrowRight className="size-3 opacity-0 transition-opacity group-hover:opacity-100" />
            </span>
            <span
              className={[
                "font-display text-[20px] font-bold leading-none tabular-nums",
                m.tone === "danger" ? "text-destructive" : m.tone === "warning" ? "text-warning" : "text-foreground",
              ].join(" ")}
            >
              {m.value}
            </span>
            <span className="text-[10.5px] font-bold uppercase tracking-[0.08em] text-muted-foreground">{m.label}</span>
            <span className="text-[10px] leading-tight text-muted-foreground">{m.foot}</span>
          </button>
        ))}
      </div>

      <div className="grid gap-3 lg:grid-cols-3">
        <Section title={t("control.todoTitle")}>
          {todo.length === 0 ? (
            <p className="flex items-center gap-1.5 py-4 text-center text-[12px] text-muted-foreground">
              <Sparkles className="size-3.5 text-success" />
              {t("control.todoEmpty")}
            </p>
          ) : (
            <ul className="divide-y">
              {todo.map((item) => (
                <li key={item.key} className="flex items-center justify-between gap-2 py-2 first:pt-0 last:pb-0">
                  <span className="text-[12px] leading-snug">{t(item.key as TranslationKey)}</span>
                  <Badge variant="warning" size="lg">
                    {item.count}
                  </Badge>
                </li>
              ))}
            </ul>
          )}
          <div className="mt-3 grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() => onOpenTab("platform")}
              className="rounded-md border px-2 py-1.5 text-[11px] font-bold text-muted-foreground hover:text-foreground"
            >
              {data.config.maintenance_mode ? t("control.maintenanceOn") : t("control.maintenanceOff")}
            </button>
            <button
              type="button"
              onClick={() => onOpenTab("translations")}
              className="rounded-md border px-2 py-1.5 text-[11px] font-bold text-muted-foreground hover:text-foreground"
            >
              {t("control.tabTranslations")} · {overview.translations_pending}
            </button>
          </div>
        </Section>

        <Section title={t("control.healthByVersion")}>
          {versions.length === 0 ? (
            <p className="py-4 text-[12px] text-muted-foreground">{t("control.healthEmpty")}</p>
          ) : (
            <ul className="space-y-1.5">
              {versions.map((row) => (
                <li key={`${row.severity}-${row.app_version}`} className="flex items-center gap-2 text-[11.5px]">
                  <Badge variant={SEVERITY_TONE[row.severity]} size="sm">
                    {t(row.severity === "critical" ? "control.severity.critical" : "control.severity.warning")}
                  </Badge>
                  <span className="font-mono text-[11px] font-bold">v{row.app_version}</span>
                  <span className="ml-auto tabular-nums text-muted-foreground">
                    {t("control.healthCounts", { open: row.open_count, total: row.occurrences })}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <button
            type="button"
            onClick={() => onOpenTab("health")}
            className="mt-2.5 flex w-full items-center justify-between rounded-md border px-2 py-1.5 text-[11px] font-bold text-muted-foreground hover:text-foreground"
          >
            {t("control.openHealth")}
            <ArrowRight className="size-3" />
          </button>
        </Section>

        <Section title={t("control.recentActions")}>
          {actions.length === 0 ? (
            <p className="py-4 text-[12px] text-muted-foreground">{t("control.actionEmpty")}</p>
          ) : (
            <ul className="space-y-2">
              {actions.slice(0, 6).map((action) => (
                <li key={action.id} className="text-[11.5px] leading-snug">
                  <div className="flex items-center gap-1.5">
                    <span className="font-bold">{actionLabel(action.action, t)}</span>
                    {action.business_id ? (
                      <span className="truncate text-muted-foreground">· {action.target_label}</span>
                    ) : null}
                  </div>
                  <div className="text-[10px] text-muted-foreground">
                    {action.admin_name} · {fmt.ago(action.created_at)}
                  </div>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-2.5 text-[10px] leading-snug text-muted-foreground">
            {t("control.auditNote", { n: actions.length })}
            {expiring > 0 ? ` ${t("control.trialHint", { n: expiring })}` : ""}
          </p>
        </Section>
      </div>
    </div>
  );
}

function share(part: number, total: number): number {
  if (!total) return 0;
  return Math.round((part / total) * 100);
}
