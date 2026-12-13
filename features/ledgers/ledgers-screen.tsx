"use client";

/**
 * Module 3 — Ledgers.
 *
 * Three books that a Ugandan shop actually keeps: who owes us (ebanja), what
 * arrived on the phone (MoMo), and what we spent (expenses). They share one
 * screen because the same person does all three, usually at closing time.
 */

import * as React from "react";
import { Building2, HandCoins, Receipt, Smartphone } from "lucide-react";
import { useSession } from "@/components/providers/session-provider";
import { useI18n } from "@/lib/i18n/provider";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useLedgersData } from "./use-ledgers-data";
import { KukopaTab } from "./kukopa-tab";
import { MomoTab } from "./momo-tab";
import { ExpensesTab } from "./expenses-tab";
import { SupplierTab, useSupplierTabBadge } from "./supplier-tab";

export function LedgersScreen() {
  const { t } = useI18n();
  const { business, branch } = useSession();
  const data = useLedgersData(business?.id, branch?.id);
  const [tab, setTab] = React.useState("kukopa");
  // Shown on the tab, not in the tab: a debt to a supplier is not something the
  // owner should have to click to discover.
  const supplierCount = useSupplierTabBadge(branch?.id);

  return (
    <div className="space-y-3 pb-4">
      <div className="min-w-0">
        <h1 className="font-display text-[22px] font-bold leading-tight tracking-tight">
          {t("ledgers.title")}
        </h1>
        <p className="mt-0.5 text-[11px] font-medium text-muted-foreground">
          {branch?.name} · {t("led.subtitle")}
        </p>
      </div>

      {!data ? (
        <div className="space-y-3">
          <Skeleton className="h-11 w-full rounded-lg" />
          <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-3">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-[86px] rounded-lg" />
            ))}
          </div>
          <Skeleton className="h-72 rounded-lg" />
        </div>
      ) : (
        <Tabs value={tab} onValueChange={setTab} className="w-full">
          <div className="overflow-x-auto pb-1 no-scrollbar">
            <TabsList className="h-11 w-max gap-0.5 p-1">
              <TabsTrigger value="kukopa" className="gap-1.5">
                <HandCoins className="size-3.5" />
                {t("led.debtors")}
                {data.debt.count > 0 && (
                  <span className="rounded bg-muted px-1 text-[9.5px] font-bold tabular">
                    {data.debt.count}
                  </span>
                )}
              </TabsTrigger>
              <TabsTrigger value="momo" className="gap-1.5">
                <Smartphone className="size-3.5" />
                {t("led.momoTab")}
                {data.momoCounts.parsed + data.momoCounts.needs_review > 0 && (
                  <span className="rounded bg-warning/20 px-1 text-[9.5px] font-bold tabular text-warning">
                    {data.momoCounts.parsed + data.momoCounts.needs_review}
                  </span>
                )}
              </TabsTrigger>
              <TabsTrigger value="expenses" className="gap-1.5">
                <Receipt className="size-3.5" />
                {t("led.expensesTab")}
              </TabsTrigger>
              <TabsTrigger value="suppliers" className="gap-1.5">
                <Building2 className="size-3.5" />
                {t("sup.tab")}
                {(supplierCount ?? 0) > 0 && (
                  <span className="rounded bg-warning/20 px-1 text-[9.5px] font-bold tabular text-warning">
                    {supplierCount}
                  </span>
                )}
              </TabsTrigger>
            </TabsList>
          </div>

          <TabsContent value="kukopa" className="mt-3">
            <KukopaTab data={data} />
          </TabsContent>
          <TabsContent value="momo" className="mt-3">
            <MomoTab data={data} />
          </TabsContent>
          <TabsContent value="expenses" className="mt-3">
            <ExpensesTab data={data} />
          </TabsContent>
          <TabsContent value="suppliers" className="mt-3">
            <SupplierTab />
          </TabsContent>
        </Tabs>
      )}
    </div>
  );
}
