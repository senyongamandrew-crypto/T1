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
import { WarrantyPanel } from "@/features/warranty/warranty-panel";
import { TradeInPanel } from "@/features/trade-in/trade-in-sheet";
import { CoreReturnsPanel } from "@/features/core-exchange/core-returns-panel";
import { SessionsBoard } from "@/features/metered/sessions-board";
import { TabsPanel } from "@/features/orders/tabs-panel";
import { PassBoard } from "@/features/orders/pass-board";
import { BayBoard } from "@/features/bays/bay-board";
import { PumpScreen } from "@/features/pumps/pump-board";
import { PrepPanel } from "@/features/inventory/prep-panel";

type Tab =
  | "tickets"
  | "float"
  | "testers"
  | "warranty"
  | "tradeIn"
  | "cores"
  | "stations"
  | "tables"
  | "kitchen"
  | "bays"
  | "pumps"
  | "prep";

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
  // Warranty and trade-ins are two halves of the same promise: what the shop
  // sold with a warranty, and what it bought back.
  const warrantyFeature = useFeature("warranty_records");
  const tradeInFeature = useFeature("trade_ins");
  // Cores are a promise on a clock: the shop holds a mechanic's money until the
  // old part comes back, and someone has to know who to ring.
  const coresFeature = useFeature("core_exchange_ledger");
  // Timed stations are a clock the shop is charging for. The board is where the
  // cashier starts, pauses and stops it — the money is still taken at the till.
  const meteredFeature = useFeature("metered_services");
  // The pass is four questions with four switches: what the table ordered
  // (order_slips), what the kitchen is cooking (the same engine's board), which
  // vehicle is in which bay (service_bays), and what the pump meters say
  // (pump_meters). Recipes are a stock question — the book and the batch prep.
  const orderSlipsFeature = useFeature("order_slips");
  const recipeFeature = useFeature("recipe_bom");
  const baysFeature = useFeature("service_bays");
  const pumpsFeature = useFeature("pump_meters");

  const ticketsOn = has("service_tickets") && ticketsFeature;
  const floatOn = has("float_shifts") && floatFeature;
  const testersOn = testersFeature;
  const warrantyOn = warrantyFeature;
  const tradeInOn = tradeInFeature;
  const coresOn = coresFeature;
  const stationsOn = meteredFeature;
  const tablesOn = orderSlipsFeature;
  const kitchenOn = orderSlipsFeature;
  const baysOn = baysFeature;
  const pumpsOn = pumpsFeature;
  const prepOn = recipeFeature;
  const tabs: Tab[] = React.useMemo(
    () => [
      ...(ticketsOn ? (["tickets"] as Tab[]) : []),
      ...(floatOn ? (["float"] as Tab[]) : []),
      ...(testersOn ? (["testers"] as Tab[]) : []),
      ...(warrantyOn ? (["warranty"] as Tab[]) : []),
      ...(tradeInOn ? (["tradeIn"] as Tab[]) : []),
      ...(coresOn ? (["cores"] as Tab[]) : []),
      ...(stationsOn ? (["stations"] as Tab[]) : []),
      ...(tablesOn ? (["tables"] as Tab[]) : []),
      ...(kitchenOn ? (["kitchen"] as Tab[]) : []),
      ...(baysOn ? (["bays"] as Tab[]) : []),
      ...(pumpsOn ? (["pumps"] as Tab[]) : []),
      ...(prepOn ? (["prep"] as Tab[]) : []),
    ],
    [
      ticketsOn,
      floatOn,
      testersOn,
      warrantyOn,
      tradeInOn,
      coresOn,
      stationsOn,
      tablesOn,
      kitchenOn,
      baysOn,
      pumpsOn,
      prepOn,
    ],
  );
  const [tab, setTab] = React.useState<Tab>(
    ticketsOn
      ? "tickets"
      : floatOn
        ? "float"
        : testersOn
          ? "testers"
          : warrantyOn
            ? "warranty"
            : tradeInOn
              ? "tradeIn"
              : stationsOn
                ? "stations"
                : "cores",
  );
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
                  : key === "testers"
                    ? t("tester.tab")
                    : key === "warranty"
                      ? t("ops.tabWarranty")
                      : key === "tradeIn"
                        ? t("ops.tabTradeIn")
                        : key === "stations"
                          ? t("metered.board")
                          : key === "tables"
                            ? t("ops.tabTables")
                            : key === "kitchen"
                              ? t("ops.tabKitchen")
                              : key === "bays"
                                ? t("ops.tabBays")
                                : key === "pumps"
                                  ? t("ops.tabPumps")
                                  : key === "prep"
                                    ? t("ops.tabPrep")
                                    : t("ops.tabCores")}
            </button>
          ))}
        </div>
      ) : null}

      {active === "tickets" ? (
        <TicketsPanel />
      ) : active === "float" ? (
        <FloatPanel />
      ) : active === "testers" ? (
        <TestersPanel />
      ) : active === "warranty" ? (
        <WarrantyPanel />
      ) : active === "tradeIn" ? (
        <TradeInPanel />
      ) : active === "stations" ? (
        <SessionsBoard />
      ) : active === "tables" ? (
        <TabsPanel />
      ) : active === "kitchen" ? (
        <PassBoard />
      ) : active === "bays" ? (
        <BayBoard />
      ) : active === "pumps" ? (
        <PumpScreen />
      ) : active === "prep" ? (
        <PrepPanel />
      ) : (
        <CoreReturnsPanel />
      )}
    </div>
  );
}
