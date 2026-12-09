"use client";

/**
 * The console's shell: six tabs, one refresh, one session.
 *
 * Everything on this screen belongs to the *platform*, never to a shop. The
 * shell loads the whole console state once (it is a local, seeded store — 18
 * shops and a few dozen logs) and hands each tab its slice plus a `reload`, so a
 * write in the tenant drawer is reflected in the overview counters immediately.
 */
import * as React from "react";
import {
  Activity,
  Building2,
  Globe2,
  LayoutDashboard,
  Languages,
  Loader2,
  RefreshCw,
  Settings2,
  UserRoundCheck,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/shell/app-header";
import { useI18n } from "@/lib/i18n/provider";
import { useControlSession } from "@/components/control/control-gate";
import {
  getControlConfig,
  getOverview,
  listActions,
  listAgents,
  listHealth,
  listTenants,
  listTranslations,
} from "@/lib/control/repository";
import type {
  AgentRow,
  ControlHealthRow,
  ControlTenant,
  PlatformAction,
  PlatformOverview,
  TranslationSuggestion,
} from "@/types/control";
import type { PlatformConfig } from "@/types/domain";
import { OverviewTab } from "./overview-tab";
import { TenantsTab } from "./tenants-tab";
import { HealthTab } from "./health-tab";
import { PlatformTab } from "./platform-tab";
import { AgentsTab } from "./agents-tab";
import { TranslationsTab } from "./translations-tab";

export type ControlData = {
  overview: PlatformOverview;
  tenants: ControlTenant[];
  health: ControlHealthRow[];
  translations: TranslationSuggestion[];
  agents: AgentRow[];
  actions: PlatformAction[];
  config: PlatformConfig;
};

type TabId = "overview" | "tenants" | "health" | "platform" | "agents" | "translations";

const TAB_TITLE = {
  overview: "control.overviewTitle",
  tenants: "control.tabTenants",
  health: "control.tabHealth",
  platform: "control.tabPlatform",
  agents: "control.tabAgents",
  translations: "control.tabTranslations",
} as const;

const TAB_SUBTITLE = {
  overview: "control.overviewSubtitle",
  tenants: "control.subTenants",
  health: "control.subHealth",
  platform: "control.subPlatform",
  agents: "control.subAgents",
  translations: "control.subTranslations",
} as const;

export function ControlScreen() {
  const { t } = useI18n();
  const { admin, canOperate } = useControlSession();
  const [tab, setTab] = React.useState<TabId>("overview");
  const [data, setData] = React.useState<ControlData | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [refreshing, setRefreshing] = React.useState(false);

  const reload = React.useCallback(async (opts?: { silent?: boolean }) => {
    if (!opts?.silent) setRefreshing(true);
    try {
      const [overview, tenants, health, translations, agents, actions, config] = await Promise.all([
        getOverview(),
        listTenants(),
        listHealth(),
        listTranslations(),
        listAgents(),
        listActions(40),
        getControlConfig(),
      ]);
      setData({ overview, tenants, health, translations, agents, actions, config });
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRefreshing(false);
    }
  }, []);

  React.useEffect(() => {
    void reload({ silent: true });
  }, [reload]);

  const openHealth = data ? data.health.filter((row) => !row.resolved_at).length : 0;
  const pendingTranslations = data ? data.translations.filter((row) => row.status === "pending").length : 0;

  const tabs: { id: TabId; label: string; icon: React.ReactNode; count?: number; danger?: boolean }[] = [
    { id: "overview", label: t("control.tabOverview"), icon: <LayoutDashboard /> },
    { id: "tenants", label: t("control.tabTenants"), icon: <Building2 />, count: data?.tenants.length },
    { id: "health", label: t("control.tabHealth"), icon: <Activity />, count: openHealth, danger: openHealth > 0 },
    { id: "platform", label: t("control.tabPlatform"), icon: <Settings2 /> },
    { id: "agents", label: t("control.tabAgents"), icon: <UserRoundCheck /> },
    { id: "translations", label: t("control.tabTranslations"), icon: <Languages />, count: pendingTranslations },
  ];

  return (
    <div className="space-y-3">
      <PageHeader
        title={t(TAB_TITLE[tab])}
        subtitle={
          tab === "overview"
            ? t("control.overviewSubtitle", { name: admin.full_name.split(" ")[0] })
            : t(TAB_SUBTITLE[tab])
        }
        action={
          <div className="flex items-center gap-2">
            {!canOperate ? <Badge variant="warning">{t("control.readOnly")}</Badge> : null}
            <Button variant="outline" size="sm" onClick={() => void reload()} disabled={refreshing}>
              {refreshing ? <Loader2 className="animate-spin" /> : <RefreshCw />}
              <span className="hidden sm:inline">{t("control.refresh")}</span>
            </Button>
          </div>
        }
      />

      <nav className="-mx-3 flex gap-1 overflow-x-auto px-3 pb-1 sm:mx-0 sm:px-0" aria-label={t("control.tabsLabel")}>
        {tabs.map((item) => {
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              aria-current={active ? "page" : undefined}
              className={[
                "inline-flex shrink-0 items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-[12px] font-bold transition-colors",
                active
                  ? "border-brand bg-brand text-brand-foreground"
                  : "border-border bg-card text-muted-foreground hover:text-foreground",
              ].join(" ")}
            >
              <span className="[&_svg]:size-3.5">{item.icon}</span>
              {item.label}
              {typeof item.count === "number" && item.count > 0 ? (
                <span
                  className={[
                    "rounded px-1 text-[9.5px] font-bold tabular-nums",
                    active
                      ? "bg-brand-foreground/20 text-brand-foreground"
                      : item.danger
                        ? "bg-destructive/12 text-destructive"
                        : "bg-muted text-muted-foreground",
                  ].join(" ")}
                >
                  {item.count}
                </span>
              ) : null}
            </button>
          );
        })}
      </nav>

      {error ? (
        <div className="hax-card border-destructive/40 p-4">
          <p className="text-[12px] font-bold text-destructive">{t("control.loadFailed")}</p>
          <p className="mt-1 break-words text-[11px] text-muted-foreground">{error}</p>
          <Button variant="outline" size="sm" className="mt-3" onClick={() => void reload()}>
            {t("control.retry")}
          </Button>
        </div>
      ) : !data ? (
        <div className="hax-card flex items-center justify-center gap-2 p-10 text-[12px] text-muted-foreground">
          <Loader2 className="size-5 animate-spin" />
          {t("control.loading")}
        </div>
      ) : tab === "overview" ? (
        <OverviewTab data={data} onOpenTab={setTab} />
      ) : tab === "tenants" ? (
        <TenantsTab data={data} reload={reload} />
      ) : tab === "health" ? (
        <HealthTab data={data} reload={reload} />
      ) : tab === "platform" ? (
        <PlatformTab data={data} reload={reload} />
      ) : tab === "agents" ? (
        <AgentsTab data={data} />
      ) : (
        <TranslationsTab data={data} reload={reload} />
      )}

      <p className="flex items-center justify-center gap-1.5 pt-2 text-[10px] text-muted-foreground">
        <Globe2 className="size-3" />
        {t("control.footerNote")}
      </p>
    </div>
  );
}
