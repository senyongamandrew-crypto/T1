/**
 * The console's arithmetic, as pure functions.
 *
 * Every number the founder reads about the business is computed here, once, so
 * the header, the agent tab and the tests cannot disagree. The SQL mirror of
 * these rules is `v_platform_overview`; the two are asserted against each other
 * in `scripts/check-control.ts`.
 */
import type {
  AgentRow,
  ControlHealthRow,
  ControlTenant,
  HealthBreakdownRow,
  PlatformOverview,
  TranslationSuggestion,
} from "@/types/control";
import type { HealthSeverity, SubscriptionState, SubscriptionTier } from "@/types/domain";

const DAY_MS = 86_400_000;

/** Whole days until an ISO timestamp; negative when it has passed. */
export function daysUntil(iso: string | null | undefined, now: Date): number | null {
  if (!iso) return null;
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return null;
  return Math.ceil((t - now.getTime()) / DAY_MS);
}

/**
 * Monthly recurring revenue for one tenant.
 *
 * Only a *paying* subscription counts: a trial, an arrears account and a
 * suspended shop are pipeline, not revenue. An annual plan is divided by 12 and
 * rounded, because the founder thinks in months and the shop pays in years.
 */
export function mrrOf(tenant: Pick<ControlTenant, "status" | "amount_ugx" | "billing_cycle">): number {
  if (tenant.status !== "active") return 0;
  return tenant.billing_cycle === "annual"
    ? Math.round(tenant.amount_ugx / 12)
    : Math.max(0, Math.round(tenant.amount_ugx));
}

export function isAtRisk(status: SubscriptionState): boolean {
  return status === "past_due" || status === "suspended";
}

/** A trial inside its last week — the founder's call list for today. */
export function trialExpiringSoon(tenant: ControlTenant, now: Date, withinDays = 7): boolean {
  if (tenant.status !== "trialing") return false;
  const left = daysUntil(tenant.trial_ends_at, now);
  return left !== null && left <= withinDays;
}

export function computeOverview(input: {
  tenants: ControlTenant[];
  health: ControlHealthRow[];
  translations: TranslationSuggestion[];
  now?: Date;
}): PlatformOverview {
  const now = input.now ?? new Date();
  const tenants = input.tenants.filter(Boolean);

  const open = input.health.filter((h) => !h.resolved_at);
  const dayAgo = now.getTime() - DAY_MS;

  return {
    businesses_total: tenants.length,
    subscriptions_active: tenants.filter((t) => t.status === "active").length,
    trials_total: tenants.filter((t) => t.status === "trialing").length,
    trials_expiring_7d: tenants.filter((t) => trialExpiringSoon(t, now, 7)).length,
    accounts_at_risk: tenants.filter((t) => isAtRisk(t.status)).length,
    accounts_suspended: tenants.filter((t) => t.status === "suspended").length,
    mrr_ugx: tenants.reduce((sum, t) => sum + mrrOf(t), 0),
    sms_credits_total: tenants.reduce((sum, t) => sum + (t.sms_credits ?? 0), 0),
    open_health_logs: open.length,
    critical_health_logs: open.filter((h) => h.severity === "critical").length,
    translations_pending: input.translations.filter((t) => t.status === "pending").length,
    health_24h: input.health.filter((h) => new Date(h.created_at).getTime() >= dayAgo).length,
  };
}

/**
 * Severity × app version, newest first. A crash that only happens on one build
 * is a release note; the same crash on three builds is a platform incident.
 */
export function healthBreakdown(rows: ControlHealthRow[]): HealthBreakdownRow[] {
  const map = new Map<string, HealthBreakdownRow>();
  for (const row of rows) {
    const version = row.app_version ?? "unknown";
    const key = `${row.severity}:${version}`;
    const existing = map.get(key);
    if (existing) {
      existing.occurrences += 1;
      if (!row.resolved_at) existing.open_count += 1;
      if (row.created_at > existing.last_seen_at) existing.last_seen_at = row.created_at;
    } else {
      map.set(key, {
        severity: row.severity,
        app_version: version,
        occurrences: 1,
        open_count: row.resolved_at ? 0 : 1,
        last_seen_at: row.created_at,
      });
    }
  }
  return [...map.values()].sort((a, b) => {
    // Critical first, then the build with the most open reports.
    if (a.severity !== b.severity) return a.severity === "critical" ? -1 : 1;
    if (b.open_count !== a.open_count) return b.open_count - a.open_count;
    return b.last_seen_at.localeCompare(a.last_seen_at);
  });
}

/** Signups per agent code, with the districts that agent covers. */
export function agentSummary(tenants: ControlTenant[]): AgentRow[] {
  const map = new Map<string, AgentRow & { districtSet: Set<string> }>();
  for (const tenant of tenants) {
    const code = tenant.agent_code;
    if (!code) continue;
    let row = map.get(code);
    if (!row) {
      row = {
        agent_code: code,
        signups: 0,
        active_paid: 0,
        trials: 0,
        at_risk: 0,
        first_signup_at: tenant.created_at,
        districts: [],
        districtSet: new Set<string>(),
      };
      map.set(code, row);
    }
    row.signups += 1;
    if (tenant.status === "active") row.active_paid += 1;
    if (tenant.status === "trialing") row.trials += 1;
    if (isAtRisk(tenant.status)) row.at_risk += 1;
    if (tenant.created_at < row.first_signup_at) row.first_signup_at = tenant.created_at;
    row.districtSet.add(tenant.district);
  }
  return [...map.values()]
    .map(({ districtSet, ...row }) => ({ ...row, districts: [...districtSet].sort() }))
    .sort((a, b) => b.signups - a.signups || a.agent_code.localeCompare(b.agent_code));
}

export type TenantFilters = {
  query?: string;
  status?: SubscriptionState | "all" | "at_risk";
  tier?: SubscriptionTier | "all";
  district?: string | "all";
  agent?: string | "all";
};

/**
 * Directory search: name, district, owner phone, agent code — the four things a
 * support call gives you before anything else.
 */
export function filterTenants(tenants: ControlTenant[], filters: TenantFilters): ControlTenant[] {
  const q = (filters.query ?? "").trim().toLowerCase();
  const digits = q.replace(/[^\d]/g, "");
  return tenants.filter((tenant) => {
    if (filters.status && filters.status !== "all") {
      if (filters.status === "at_risk" ? !isAtRisk(tenant.status) : tenant.status !== filters.status) return false;
    }
    if (filters.tier && filters.tier !== "all" && tenant.plan_tier !== filters.tier) return false;
    if (filters.district && filters.district !== "all" && tenant.district !== filters.district) return false;
    if (filters.agent && filters.agent !== "all" && (tenant.agent_code ?? "") !== filters.agent) return false;
    if (!q) return true;
    const haystack = `${tenant.name} ${tenant.district} ${tenant.agent_code ?? ""} ${tenant.owner_name}`.toLowerCase();
    if (haystack.includes(q)) return true;
    if (digits.length >= 3 && tenant.owner_phone.replace(/[^\d]/g, "").includes(digits)) return true;
    return false;
  });
}

/** Trial urgency tone, for the directory badge. */
export function trialTone(daysLeft: number | null): "muted" | "warning" | "danger" {
  if (daysLeft === null) return "muted";
  if (daysLeft < 0) return "danger";
  if (daysLeft <= 3) return "warning";
  return "muted";
}

/**
 * A one-line "what needs you today" for the overview. Deterministic order:
 * incidents, then at-risk money, then trials about to lapse.
 */
export function founderToDo(overview: PlatformOverview): { key: string; count: number }[] {
  const out: { key: string; count: number }[] = [];
  if (overview.critical_health_logs > 0) out.push({ key: "control.todoIncidents", count: overview.critical_health_logs });
  if (overview.accounts_suspended > 0) out.push({ key: "control.todoSuspended", count: overview.accounts_suspended });
  if (overview.trials_expiring_7d > 0) out.push({ key: "control.todoTrials", count: overview.trials_expiring_7d });
  if (overview.translations_pending > 0) out.push({ key: "control.todoTranslations", count: overview.translations_pending });
  return out;
}

/** Severity ordering used by the feed. */
export const SEVERITY_ORDER: Record<HealthSeverity, number> = { critical: 0, warning: 1 };
