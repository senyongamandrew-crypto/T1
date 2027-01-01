"use client";

/**
 * CRM & Marketing — the online half of Hax.
 *
 * Four tabs, in the order a shop adopts them: the codes on the tables, the people
 * those codes brought in, the messages that bring them back, and the settings that
 * decide what the card promises.
 *
 * The gate is drawn, not enforced: `useMarketing` says whether this person and
 * this plan may see the module, `lib/db/marketing.ts` refuses the write anyway.
 * The two messages a closed module can give are deliberately different — "your
 * plan does not include this" (with a way to change it) and "this is switched off"
 * (with a way back on) — because they are different problems.
 */

import * as React from "react";
import Link from "next/link";
import { useLiveQuery } from "dexie-react-hooks";
import { ArrowRight, Lock, Megaphone, QrCode, Settings2, Sparkles, Users } from "lucide-react";
import { useI18n } from "@/lib/i18n/provider";
import { getDb } from "@/lib/db";
import { marketingSettingsOf } from "@/lib/marketing/gate";
import { QrPanel } from "./qr-panel";
import { CustomersPanel } from "./customers-panel";
import { CampaignsPanel } from "./campaigns-panel";
import { MarketingSettingsPanel } from "./settings-panel";
import { useMarketing } from "./use-marketing";
import { PageHeader } from "@/components/shell/app-header";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useCapabilities } from "@/lib/hooks/use-capabilities";
import { cn } from "@/lib/utils";

type TabKey = "qr" | "customers" | "campaigns" | "settings";

const TABS: { key: TabKey; icon: React.ElementType; labelKey: "mkt.tab.qr" | "mkt.tab.customers" | "mkt.tab.campaigns" | "mkt.tab.settings" }[] = [
  { key: "qr", icon: QrCode, labelKey: "mkt.tab.qr" },
  { key: "customers", icon: Users, labelKey: "mkt.tab.customers" },
  { key: "campaigns", icon: Megaphone, labelKey: "mkt.tab.campaigns" },
  { key: "settings", icon: Settings2, labelKey: "mkt.tab.settings" },
];

export function MarketingScreen() {
  const { t } = useI18n();
  const { ready, business, access, ctx } = useMarketing();
  // Codes on the tables are a guest-ordering screen, so they come from the trade
  // table: a supermarket keeps customers, rewards and SMS, and never sees the QR
  // tab it has no menu for.
  const caps = useCapabilities();
  const tabs = React.useMemo(
    () => (caps.hasQrSelfOrdering ? TABS : TABS.filter((row) => row.key !== "qr")),
    [caps.hasQrSelfOrdering],
  );
  const [tab, setTab] = React.useState<TabKey>(caps.hasQrSelfOrdering ? "qr" : "customers");
  const activeTab: TabKey = tab === "qr" && !caps.hasQrSelfOrdering ? "customers" : tab;

  const counts = useLiveQuery(async () => {
    if (!business) return null;
    const db = getDb();
    const [customers, rewards, stations, campaigns] = await Promise.all([
      db.customers.where("business_id").equals(business.id).toArray(),
      db.reward_redemptions.where("business_id").equals(business.id).toArray(),
      db.qr_stations.where("business_id").equals(business.id).toArray(),
      db.sms_campaigns.where("business_id").equals(business.id).toArray(),
    ]);
    const now = Date.now();
    return {
      customers: customers.filter((row) => row.deleted_at === null).length,
      optedIn: customers.filter((row) => row.deleted_at === null && row.sms_opt_in && !row.opt_out_at).length,
      live: rewards.filter((row) => row.status === "ACTIVE" && new Date(row.expires_at).getTime() > now).length,
      scans: stations.reduce((sum, row) => sum + (row.scan_count ?? 0), 0),
      sent: campaigns.filter((row) => row.status === "SENT").length,
    };
  }, [business?.id]);

  const settings = business ? marketingSettingsOf(business) : null;

  if (!ready || !business) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-7 w-48" />
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  if (!access.allowed) {
    return <ClosedModule reason={access.reason} />;
  }

  return (
    <div className="space-y-4">
      <PageHeader
        title={t("mkt.title")}
        subtitle={t("mkt.subtitle", { business: business.name })}
        action={
          <div className="hidden items-center gap-2 sm:flex">
            <span className="rounded-lg border bg-card px-2.5 py-1.5 text-[11px] font-semibold tabular-nums">
              {t("mkt.stat.credits", { n: settings?.sms_credits_balance ?? 0 })}
            </span>
          </div>
        }
      />

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Stat label={t("mkt.stat.customers")} value={counts?.customers ?? 0} hint={t("mkt.stat.optedIn", { n: counts?.optedIn ?? 0 })} />
        <Stat label={t("mkt.stat.rewards")} value={counts?.live ?? 0} hint={t("mkt.stat.rewardsHint")} />
        <Stat label={t("mkt.stat.scans")} value={counts?.scans ?? 0} hint={t("mkt.stat.scansHint")} />
        <Stat label={t("mkt.stat.sent")} value={counts?.sent ?? 0} hint={t("mkt.stat.sentHint")} />
      </div>

      <Tabs value={activeTab} onValueChange={(value) => setTab(value as TabKey)}>
        <TabsList className="w-full justify-start overflow-x-auto">
          {tabs.map(({ key, icon: Icon, labelKey }) => (
            <TabsTrigger key={key} value={key}>
              <Icon className="size-3.5" aria-hidden />
              {t(labelKey)}
            </TabsTrigger>
          ))}
        </TabsList>
        {caps.hasQrSelfOrdering ? (
          <TabsContent value="qr" className="mt-3">
            {ctx && <QrPanel ctx={ctx} slug={settings?.slug ?? ""} businessName={business.name} logoUrl={business.logo_url ?? null} />}
          </TabsContent>
        ) : null}
        <TabsContent value="customers" className="mt-3">
          {ctx && <CustomersPanel ctx={ctx} />}
        </TabsContent>
        <TabsContent value="campaigns" className="mt-3">
          {ctx && <CampaignsPanel ctx={ctx} balance={settings?.sms_credits_balance ?? 0} />}
        </TabsContent>
        <TabsContent value="settings" className="mt-3">
          {ctx && <MarketingSettingsPanel ctx={ctx} />}
        </TabsContent>
      </Tabs>
    </div>
  );
}

function Stat({ label, value, hint }: { label: string; value: number; hint: string }) {
  return (
    <div className="hax-card p-3">
      <div className="text-[10px] font-bold uppercase tracking-[0.1em] text-muted-foreground">{label}</div>
      <div className="mt-1 font-display text-xl font-bold tabular-nums">{value}</div>
      <div className="mt-0.5 text-[10.5px] leading-snug text-muted-foreground">{hint}</div>
    </div>
  );
}

/**
 * The closed module.
 *
 * A plan gate gets the upgrade path and an explicit promise about the till, which
 * is the thing an owner actually worries about: "does buying this break what I use
 * every day?" It does not — the till, the shelf and the books are on every plan.
 */
function ClosedModule({ reason }: { reason: "plan" | "role" | "off" }) {
  const { t } = useI18n();
  const copy = {
    plan: { title: t("mkt.gate.planTitle"), body: t("mkt.gate.planBody") },
    role: { title: t("mkt.gate.roleTitle"), body: t("mkt.gate.roleBody") },
    off: { title: t("mkt.gate.offTitle"), body: t("mkt.gate.offBody") },
  }[reason];

  return (
    <div className="mx-auto mt-6 max-w-md">
      <div className="hax-card p-5 text-center">
        <span className={cn("mx-auto flex size-12 items-center justify-center rounded-xl", reason === "plan" ? "bg-brand/12 text-brand" : "bg-muted text-muted-foreground")}>
          {reason === "plan" ? <Sparkles className="size-5" /> : <Lock className="size-5" />}
        </span>
        <h1 className="mt-3 font-display text-lg font-bold">{copy.title}</h1>
        <p className="mx-auto mt-1 max-w-[38ch] text-[12.5px] leading-relaxed text-muted-foreground">{copy.body}</p>
        <div className="mt-4 flex flex-col gap-2">
          {reason === "plan" && (
            <Button asChild>
              <Link href="/pay">
                {t("mkt.gate.upgrade")}
                <ArrowRight className="size-4" />
              </Link>
            </Button>
          )}
          <Button asChild variant="outline">
            <Link href="/home">{t("mkt.back")}</Link>
          </Button>
        </div>
      </div>
      <p className="mt-3 text-center text-[11px] leading-relaxed text-muted-foreground">{t("mkt.gate.tillSafe")}</p>
    </div>
  );
}
