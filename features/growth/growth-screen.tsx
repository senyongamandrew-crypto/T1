"use client";

/**
 * Module 4 — Growth.
 *
 * Three rooms, one door: what a lender sees (capital score), what URA sees
 * (tax centre), and what a feature phone sees (*284# companion). They belong
 * together because all three are the same argument — "this shop is real, and
 * here is the paper trail" — made to three different audiences.
 *
 * The tax room is Owner/Manager only (it carries VAT liability and profit
 * exposure). A cashier sees the score and the phone simulator, which is what a
 * cashier can act on anyway.
 */

import * as React from "react";
import { Landmark, PhoneCall, ReceiptText } from "lucide-react";
import { useI18n } from "@/lib/i18n/provider";
import { useSession } from "@/components/providers/session-provider";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useGrowthData } from "./use-growth-data";
import { CapitalTab } from "./capital-tab";
import { TaxTab } from "./tax-tab";
import { UssdTab } from "./ussd-tab";
import { ProfitPanel } from "@/components/shared/profit-panel";

export function GrowthScreen() {
  const { t } = useI18n();
  const { business, branch, can } = useSession();
  const data = useGrowthData(business?.id, branch?.id);
  const [tab, setTab] = React.useState("capital");

  const canTax = can("efris.submit");

  return (
    <div className="space-y-3 pb-4">
      <div className="min-w-0">
        <h1 className="font-display text-[22px] font-bold leading-tight tracking-tight">
          {t("growth.title")}
        </h1>
        <p className="mt-0.5 text-[11px] font-medium text-muted-foreground">
          {branch?.name} · {t("growth.subtitle")}
        </p>
      </div>

      {data ? <ProfitPanel pnl={data.pnl} /> : null}

      {!data ? (
        <div className="space-y-3">
          <Skeleton className="h-11 w-full rounded-lg" />
          <Skeleton className="h-[188px] rounded-lg" />
          <Skeleton className="h-56 rounded-lg" />
        </div>
      ) : (
        <Tabs value={tab} onValueChange={setTab} className="w-full">
          <div className="overflow-x-auto pb-1 no-scrollbar">
            <TabsList className="h-11 w-max gap-0.5 p-1">
              <TabsTrigger value="capital" className="gap-1.5">
                <Landmark className="size-3.5" />
                {t("growth.tabCapital")}
              </TabsTrigger>
              {canTax && (
                <TabsTrigger value="tax" className="gap-1.5">
                  <ReceiptText className="size-3.5" />
                  {t("growth.tabTax")}
                  {data.efris.rejected > 0 && (
                    <span className="rounded bg-destructive/15 px-1 text-[9.5px] font-bold tabular text-destructive">
                      {data.efris.rejected}
                    </span>
                  )}
                </TabsTrigger>
              )}
              <TabsTrigger value="ussd" className="gap-1.5">
                <PhoneCall className="size-3.5" />
                {t("growth.tabUssd")}
              </TabsTrigger>
            </TabsList>
          </div>

          <TabsContent value="capital" className="mt-3">
            <CapitalTab data={data} />
          </TabsContent>
          {canTax && (
            <TabsContent value="tax" className="mt-3">
              <TaxTab data={data} />
            </TabsContent>
          )}
          <TabsContent value="ussd" className="mt-3">
            <UssdTab data={data} />
          </TabsContent>
        </Tabs>
      )}
    </div>
  );
}
