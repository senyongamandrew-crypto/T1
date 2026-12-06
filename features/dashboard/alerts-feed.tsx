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

const SEVERITY_CLASS = {
  danger: "border-l-destructive bg-destructive/[0.06]",
  warning: "border-l-warning bg-warning/[0.06]",
  info: "border-l-info bg-info/[0.05]",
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
      padded={alerts.length > 0}
    >
      {alerts.length === 0 ? (
        <div className="p-3.5">
          <EmptyState title={t("dash.alertsClear")} icon={ShieldCheck} />
        </div>
      ) : (
        <ul className="space-y-1.5">
          {alerts.map((alert) => {
            const meta = KIND_META[alert.kind];
            const Icon = alert.kind === "stock" && alert.severity === "danger" ? AlertTriangle : meta.icon;
            return (
              <li key={alert.id}>
                <Link
                  href={alert.href}
                  className={cn(
                    "tap flex items-center gap-2.5 rounded-lg border border-l-[3px] px-2.5 py-2 transition-colors hover:bg-muted/50",
                    SEVERITY_CLASS[alert.severity],
                  )}
                >
                  <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-card text-foreground/70 shadow-sm">
                    <Icon className="size-3.5" />
                  </span>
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
