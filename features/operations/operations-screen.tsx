"use client";

/**
 * Operations — the screen a goods-only shop never sees.
 *
 * A salon, a workshop and an agent share a shape: work that arrives before the
 * money does. That shape is a module, not a category, so a hybrid shop (a
 * hardware dealer who also wires houses) gets both panels and a kiosk gets
 * neither. The tabs are built from the modules the business actually runs —
 * there is no "you have not enabled this" upsell at the counter.
 */
import * as React from "react";
import Link from "next/link";
import { Sparkles } from "lucide-react";
import { PageHeader } from "@/components/shell/app-header";
import { EmptyState } from "@/components/shared/bits";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/lib/i18n/provider";
import { useModules } from "@/lib/hooks/use-modules";
import { useFeature } from "@/lib/hooks/use-features";
import { cn } from "@/lib/utils";
import { FloatPanel } from "./float-panel";
import { TicketsPanel } from "./tickets-panel";
import { TestersPanel } from "./testers-panel";

type Tab = "tickets" | "float" | "testers";

export function OperationsScreen() {
  const { t } = useI18n();
  const { has, category } = useModules();
  // Two questions, both must be yes: the trade has the module (Step 1) and the
  // owner left its feature switched on (Step 2). Either one off hides the tab.
  const ticketsFeature = useFeature("service_tickets");
  const floatFeature = useFeature("float_shift_tracking");
  // Testers are stock, not a module: a cosmetics counter, a salon or a pharmacy
  // opens a piece for customers to try, and the board is where that piece ends.
  const testersFeature = useFeature("tester_tracking");

  const ticketsOn = has("service_tickets") && ticketsFeature;
  const floatOn = has("float_shifts") && floatFeature;
  const testersOn = testersFeature;
  const tabs: Tab[] = React.useMemo(
    () => [
      ...(ticketsOn ? (["tickets"] as Tab[]) : []),
      ...(floatOn ? (["float"] as Tab[]) : []),
      ...(testersOn ? (["testers"] as Tab[]) : []),
    ],
    [ticketsOn, floatOn, testersOn],
  );
  const [tab, setTab] = React.useState<Tab>(ticketsOn ? "tickets" : floatOn ? "float" : "testers");
  const active = tabs.includes(tab) ? tab : tabs[0];

  if (tabs.length === 0) {
    return (
      <div className="space-y-3.5">
        <PageHeader title={t("ops.title")} subtitle={t("ops.subtitle")} />
        <section className="hax-card">
          <EmptyState
            icon={Sparkles}
            title={t("ops.noModules")}
            description={t("ops.noModulesHint")}
            action={
              <Button asChild size="sm" variant="outline" className="mt-2">
                <Link href="/settings">{t("ops.openSettings")}</Link>
              </Button>
            }
          />
        </section>
      </div>
    );
  }

  return (
    <div className="space-y-3.5">
      <PageHeader
        title={t("ops.title")}
        subtitle={`${category.emoji} ${t(category.labelKey)}`}
      />

      {tabs.length > 1 ? (
        <div className="flex gap-1 rounded-lg bg-muted p-1" role="tablist" aria-label={t("ops.title")}>
          {tabs.map((key) => (
            <button
              key={key}
              role="tab"
              aria-selected={active === key}
              onClick={() => setTab(key)}
              className={cn(
                "min-h-[38px] flex-1 rounded-md px-3 text-[12.5px] font-semibold transition-colors",
                active === key ? "bg-card text-foreground shadow-[inset_0_-2px_0_0_hsl(var(--brand))]" : "text-muted-foreground",
              )}
            >
              {key === "tickets"
                ? t("ops.tabTickets")
                : key === "float"
                  ? t("ops.tabFloat")
                  : t("tester.tab")}
            </button>
          ))}
        </div>
      ) : null}

      {active === "tickets" ? (
        <TicketsPanel />
      ) : active === "float" ? (
        <FloatPanel />
      ) : (
        <TestersPanel />
      )}
    </div>
  );
}
