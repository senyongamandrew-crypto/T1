"use client";

import * as React from "react";
import Link from "next/link";
import { AlertTriangle, ChevronRight, HandCoins, PackageX, ShieldCheck, Smartphone, Truck } from "lucide-react";
import { useI18n } from "@/lib/i18n/provider";
import { ugx } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Section } from "@/components/shared/section";
import { EmptyState } from "@/components/shared/bits";
import type { DashboardAlert } from "@/lib/hooks/use-dashboard-data";

const KIND_META = {
  stock: { icon: PackageX, tone: "warning" as const },
  credit: { icon: HandCoins, tone: "warning" as const },
  escrow: { icon: Truck, tone: "info" as const },
  momo: { icon: Smartphone, tone: "info" as const },
};

const SEVERITY_RULE = {
  danger: "border-l-destructive",
  warning: "border-l-warning",
  info: "border-l-info",
};

export function AlertsFeed({ alerts }: { alerts: DashboardAlert[] }) {
  const { t } = useI18n();

  const titleOf = (a: DashboardAlert) => {
    switch (a.kind) {
      case "stock":
        return a.outOfStock
          ? t("dash.alertStockOut", { count: a.outOfStock })
          : t("dash.alertStockLow", { count: a.count });
      case "credit":
        return t("dash.alertCredit", { count: a.count });
      case "escrow":
        return t("dash.alertEscrow", { count: a.count });
      case "momo":
        return t("dash.alertMomo", { count: a.count });
    }
  };

  return (
    <Section
      title={t("dash.alerts")}
      action={alerts.length ? String(alerts.length) : undefined}
      padded={false}
    >
      {alerts.length === 0 ? (
        <div className="p-3.5">
          <EmptyState
            title={t("dash.alertsClear")}
            description={t("dash.alertsClearHint")}
            icon={ShieldCheck}
          />
        </div>
      ) : (
        <ul className="divide-y divide-border">
          {alerts.map((alert) => {
            const meta = KIND_META[alert.kind];
            const Icon = alert.kind === "stock" && alert.severity === "danger" ? AlertTriangle : meta.icon;
            return (
              <li key={alert.id}>
                <Link
                  href={alert.href}
                  className={cn(
                    "flex min-h-[48px] items-center gap-2.5 border-l-2 px-3 py-2 transition-colors hover:bg-muted/60",
                    SEVERITY_RULE[alert.severity],
                  )}
                >
                  <Icon className="size-4 shrink-0 text-foreground/60" aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[12px] font-bold leading-tight">{titleOf(alert)}</span>
                    <span className="mt-0.5 block truncate text-[10.5px] leading-tight text-muted-foreground">
                      {alert.names.length ? alert.names.join("  ·  ") : "\u00A0"}
                    </span>
                  </span>
                  {typeof alert.amount === "number" && alert.amount > 0 && (
                    <span className="shrink-0 text-[11px] font-bold tabular text-foreground/80">
                      {ugx(alert.amount)}
                    </span>
                  )}
                  <ChevronRight className="size-3.5 shrink-0 text-muted-foreground/60" />
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </Section>
  );
}
