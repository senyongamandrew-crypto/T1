"use client";

/**
 * The tenant directory: every shop on the platform, one row each, searchable by
 * name, owner, district, agent code or phone. Tapping a row opens the owner
 * drawer; nothing here is editable in place, because every change has to carry a
 * reason into the audit trail.
 */
import * as React from "react";
import { ChevronRight, Search, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EmptyState } from "@/components/shared/bits";
import { useI18n } from "@/lib/i18n/provider";
import { useFormat } from "@/lib/i18n/format";
import { prettyPhone } from "@/lib/format";
import { daysUntil, filterTenants, trialTone, type TenantFilters } from "@/lib/control/metrics";
import type { ControlData } from "./control-screen";
import { CATEGORY_KEY, PLAN_KEY, STATUS_KEY, STATUS_TONE } from "./labels";
import { TenantDrawer } from "./tenant-drawer";

type StatusFilter = NonNullable<TenantFilters["status"]>;
const STATUS_FILTERS: StatusFilter[] = ["all", "active", "trialing", "past_due", "suspended", "at_risk"];

export function TenantsTab({ data, reload }: { data: ControlData; reload: (o?: { silent?: boolean }) => Promise<void> }) {
  const { t: tr } = useI18n();
  const fmt = useFormat();
  const [filters, setFilters] = React.useState<TenantFilters>({ query: "", status: "all", tier: "all" });
  const [openId, setOpenId] = React.useState<string | null>(null);

  const rows = React.useMemo(() => filterTenants(data.tenants, filters), [data.tenants, filters]);
  const open = openId ? data.tenants.find((row) => row.business_id === openId) ?? null : null;
  const districts = React.useMemo(
    () => Array.from(new Set(data.tenants.map((row) => row.district))).sort(),
    [data.tenants],
  );
  const activeFilters = (filters.status && filters.status !== "all" ? 1 : 0) + (filters.tier && filters.tier !== "all" ? 1 : 0) + (filters.district ? 1 : 0);

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[200px] flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={filters.query ?? ""}
            onChange={(event) => setFilters((prev) => ({ ...prev, query: event.target.value }))}
            placeholder={tr("control.searchPlaceholder")}
            className="h-10 pl-9 text-[12.5px]"
            aria-label={tr("control.searchPlaceholder")}
          />
        </div>
        <select
          value={filters.district ?? "all"}
          onChange={(event) => setFilters((prev) => ({ ...prev, district: event.target.value }))}
          className="h-10 rounded-md border bg-card px-2 text-[12px] font-semibold"
          aria-label={tr("control.district")}
        >
          <option value="all">{tr("control.allDistricts")}</option>
          {districts.map((district) => (
            <option key={district} value={district}>
              {district}
            </option>
          ))}
        </select>
        <select
          value={filters.tier ?? "all"}
          onChange={(event) => setFilters((prev) => ({ ...prev, tier: event.target.value as TenantFilters["tier"] }))}
          className="h-10 rounded-md border bg-card px-2 text-[12px] font-semibold"
          aria-label={tr("control.plan")}
        >
          <option value="all">{tr("control.allPlans")}</option>
          <option value="free_starter">{tr("control.tier.starter")}</option>
          <option value="pro_shop">{tr("control.tier.growth")}</option>
          <option value="enterprise_branch">{tr("control.tier.pro")}</option>
        </select>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {STATUS_FILTERS.map((status) => {
          const active = (filters.status ?? "all") === status;
          return (
            <button
              key={status}
              type="button"
              onClick={() => setFilters((prev) => ({ ...prev, status }))}
              className={[
                "rounded-md border px-2 py-1 text-[11px] font-bold transition-colors",
                active ? "border-brand bg-brand-soft text-brand-ink" : "border-border bg-card text-muted-foreground hover:text-foreground",
              ].join(" ")}
            >
              {status === "all"
                ? tr("control.filterAll")
                : status === "at_risk"
                  ? tr("control.filterAtRisk")
                  : tr(STATUS_KEY[status as Exclude<StatusFilter, "all" | "at_risk">])}
            </button>
          );
        })}
        {activeFilters > 0 || filters.query ? (
          <Button variant="ghost" size="sm" onClick={() => setFilters({ query: "", status: "all", tier: "all" })}>
            <X />
            {tr("control.clearFilters")}
          </Button>
        ) : null}
        <span className="ml-auto text-[10.5px] font-semibold text-muted-foreground">
          {tr("control.resultCount", { n: rows.length, total: data.tenants.length })}
        </span>
      </div>

      {rows.length === 0 ? (
        <EmptyState
          icon={Search}
          title={tr("control.noTenantsTitle")}
          description={tr("control.noTenantsBody")}
        />
      ) : (
        <div className="hax-card overflow-hidden">
          <div className="hidden grid-cols-[1.6fr_0.8fr_1fr_0.7fr_1.1fr_0.6fr_0.8fr] gap-2 border-b bg-muted/40 px-3 py-2 text-[9.5px] font-bold uppercase tracking-[0.09em] text-muted-foreground lg:grid">
            <span>{tr("control.colBusiness")}</span>
            <span>{tr("control.colDistrict")}</span>
            <span>{tr("control.colOwner")}</span>
            <span>{tr("control.colPlan")}</span>
            <span>{tr("control.colStatus")}</span>
            <span className="text-right">{tr("control.colSms")}</span>
            <span>{tr("control.colSync")}</span>
          </div>
          <ul className="divide-y">
            {rows.map((row) => {
              const left = daysUntil(row.status === "trialing" ? row.trial_ends_at : row.current_period_end, new Date());
              return (
                <li key={row.business_id}>
                  <button
                    type="button"
                    onClick={() => setOpenId(row.business_id)}
                    className="grid w-full grid-cols-1 items-center gap-1.5 px-3 py-2.5 text-left transition-colors hover:bg-muted/50 lg:grid-cols-[1.6fr_0.8fr_1fr_0.7fr_1.1fr_0.6fr_0.8fr] lg:gap-2"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-brand-soft text-[11px] font-bold text-brand-ink">
                        {row.name.slice(0, 1)}
                      </span>
                      <span className="min-w-0">
                        <span className="block truncate text-[12.5px] font-bold leading-tight">{row.name}</span>
                        <span className="block truncate text-[10px] text-muted-foreground">
                          {tr(CATEGORY_KEY[row.category])} · {row.agent_code ?? tr("platform.agentNone")}
                        </span>
                      </span>
                    </div>
                    <span className="text-[11.5px] text-muted-foreground lg:text-foreground">{row.district}</span>
                    <span className="truncate text-[11.5px] tabular-nums">
                      {row.owner_name}
                      <span className="block text-[10px] text-muted-foreground">{prettyPhone(row.owner_phone)}</span>
                    </span>
                    <span>
                      <Badge variant="outline" size="sm">{tr(PLAN_KEY[row.plan])}</Badge>
                    </span>
                    <span className="flex flex-wrap items-center gap-1">
                      <Badge variant={STATUS_TONE[row.status]} size="sm">{tr(STATUS_KEY[row.status])}</Badge>
                      {left !== null ? (
                        <Badge variant={left <= 7 ? trialTone(left) : "muted"} size="sm">
                          {row.status === "trialing"
                            ? tr("control.daysLeft", { n: Math.max(0, left) })
                            : fmt.date(row.current_period_end ?? "")}
                        </Badge>
                      ) : null}
                    </span>
                    <span className="text-[11.5px] tabular-nums lg:text-right">{row.sms_credits.toLocaleString("en-UG")}</span>
                    <span className="flex items-center justify-between gap-1 text-[10.5px] text-muted-foreground">
                      {row.last_sync_at ? fmt.ago(row.last_sync_at) : tr("control.never")}
                      <ChevronRight className="size-3.5 shrink-0 lg:hidden" />
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      <p className="text-[10px] leading-snug text-muted-foreground">{tr("control.privacyNote")}</p>

      {open ? (
        <TenantDrawer
          tenant={open}
          actions={data.actions.filter((action) => action.business_id === open.business_id)}
          onClose={() => setOpenId(null)}
          reload={reload}
        />
      ) : null}
    </div>
  );
}
