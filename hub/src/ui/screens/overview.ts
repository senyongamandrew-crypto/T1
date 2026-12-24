/**
 * The opening screen: is the platform healthy, who needs a call today, and what
 * changed while nobody was looking.
 */
import type { HealthSample, Tenant } from "../../types";
import {
  ACTION_LABEL,
  computeKpis,
  daysUntil,
  dateTime,
  maintenanceFor,
  planOf,
  relative,
  ugx,
  usageOf,
} from "../../core/hub";
import type { HubState } from "../../state/store";
import { html, Raw } from "../dom";
import { emptyState, healthBadge, icon, kpi, panel, tierBadge } from "../components";

export type Alert = {
  tone: "danger" | "warn" | "info";
  title: string;
  detail: string;
  tenantId: string | null;
  /** The action to run; when there is no tenant, `screenId` says where to go. */
  action: string;
  screenId?: string;
};

/** The call list. Ordered by how expensive it is to ignore. */
export function buildAlerts(state: HubState): Alert[] {
  const data = state.data;
  if (!data) return [];
  const out: Alert[] = [];
  const now = new Date();

  if (data.platform.active) {
    out.push({
      tone: "danger",
      title: "Platform-wide maintenance is live",
      detail: `${data.platform.title} — every shop is ${data.platform.readOnly ? "read-only" : "blocked"}${
        data.platform.endsAt ? ` until ${dateTime(data.platform.endsAt)}` : ""
      }.`,
      tenantId: null,
      action: "go",
      screenId: "maintenance",
    });
  }

  for (const tenant of data.tenants) {
    const plan = planOf(data.plans, tenant.planId);
    const maint = maintenanceFor(tenant, data.platform, now);
    if (tenant.health === "down" && tenant.status !== "cancelled") {
      const hours = Math.round((now.getTime() - new Date(tenant.lastSyncAt).getTime()) / 3_600_000);
      out.push({
        tone: "danger",
        title: `${tenant.name} is not syncing`,
        detail:
          hours >= 24
            ? `No heartbeat for ${Math.round(hours / 24)} days. The phone may be off, or the account abandoned.`
            : `Last sync ${relative(tenant.lastSyncAt)} — check the connection before assuming the shop is quiet.`,
        tenantId: tenant.id,
        action: "tenant-open",
      });
    }
    if (tenant.status === "trial") {
      const left = daysUntil(tenant.trialEndsAt, now);
      if (left !== null && left <= 3 && left >= 0) {
        out.push({
          tone: "warn",
          title: `${tenant.name} trial ends ${left === 0 ? "today" : `in ${left} day${left === 1 ? "" : "s"}`}`,
          detail: `${plan?.name ?? "No plan"} · ${tenant.ownerName} · ${tenant.ownerPhone}. A call now is a subscription later.`,
          tenantId: tenant.id,
          action: "tenant-open",
        });
      }
    }
    if (tenant.status === "grace_period") {
      const left = daysUntil(tenant.graceUntil, now);
      out.push({
        tone: left !== null && left <= 2 ? "danger" : "warn",
        title: `${tenant.name} in grace${left !== null ? ` — ${Math.max(left, 0)} day${left === 1 ? "" : "s"} left` : ""}`,
        detail: `Grace ends ${dateTime(tenant.graceUntil)}. After that the shop is blocked, and the owner will call you.`,
        tenantId: tenant.id,
        action: "tenant-open",
      });
    }
    if (tenant.status === "suspended" && !tenant.suspendedReason) {
      out.push({
        tone: "warn",
        title: `${tenant.name} is suspended with no reason`,
        detail: "A suspension without a reason cannot be defended on the phone. Add one.",
        tenantId: tenant.id,
        action: "tenant-open",
      });
    }
    if (tenant.status === "active" && tenant.renewalAt) {
      const left = daysUntil(tenant.renewalAt, now);
      if (left !== null && left >= 0 && left <= 7) {
        out.push({
          tone: "info",
          title: `${tenant.name} renews in ${left} day${left === 1 ? "" : "s"}`,
          detail: `${plan ? ugx(plan.priceUgx) : "—"} · ${tenant.ownerName} · ${tenant.ownerPhone}`,
          tenantId: tenant.id,
          action: "tenant-open",
        });
      }
    }
    if (maint.active && maint.scope === "tenant") {
      out.push({
        tone: "info",
        title: `${tenant.name} is in a maintenance window`,
        detail: `${maint.title ?? "Maintenance"} — ${maint.readOnly ? "read-only" : "blocked"}${
          maint.endsAt ? ` until ${dateTime(maint.endsAt)}` : ", no end time set"
        }.`,
        tenantId: tenant.id,
        action: "tenant-open",
      });
    }
    const usage = usageOf(tenant, plan);
    if ((usage.atSeatLimit || usage.atBranchLimit) && tenant.status !== "cancelled") {
      out.push({
        tone: "warn",
        title: `${tenant.name} has hit a limit`,
        detail: `${usage.seats} seats and ${usage.branches} branches on ${plan?.name ?? "its plan"}. Upsell or trim.`,
        tenantId: tenant.id,
        action: "tenant-open",
      });
    }
  }

  const order = { danger: 0, warn: 1, info: 2 } as const;
  return out.sort((a, b) => order[a.tone] - order[b.tone]).slice(0, 9);
}

function latestSamples(health: HealthSample[]): Map<string, HealthSample[]> {
  const byTenant = new Map<string, HealthSample[]>();
  for (const sample of [...health].sort((a, b) => a.at.localeCompare(b.at))) {
    const list = byTenant.get(sample.tenantId) ?? [];
    list.push(sample);
    byTenant.set(sample.tenantId, list);
  }
  return byTenant;
}

function sparkline(samples: HealthSample[]): Raw {
  const values = samples.slice(-8).map((s) => (s.ok ? Math.max(s.latencyMs, 40) : 0));
  const max = Math.max(...values, 600);
  return html`<span class="spark" aria-hidden="true">
    ${values.map((v) => html`<i class=${v === 0 ? "spark__bar spark__bar--dead" : "spark__bar"} style="height:${Math.max(8, Math.round((v / max) * 100))}%"></i>`)}
  </span>`;
}

function tenantHealthRow(tenant: Tenant, samples: HealthSample[]): Raw {
  const latest = samples[samples.length - 1];
  return html`<button class="healthrow" type="button" data-act="tenant-open" data-id="${tenant.id}">
  <span class="healthrow__name">
    <strong>${tenant.name}</strong>
    <small>${tenant.accountNo}</small>
  </span>
  ${sparkline(samples)}
  <span class="healthrow__meta">
    ${latest ? html`<span class="mono">${latest.ok ? `${latest.latencyMs}ms` : "offline"}</span>` : html`<span class="mono">—</span>`}
    <small>${relative(tenant.lastSyncAt)}</small>
  </span>
  ${healthBadge(tenant.health)}
</button>`;
}

export function renderOverview(state: HubState): Raw {
  const data = state.data;
  if (!data) return emptyState({ title: "No data", body: "The registry is empty." });

  const k = computeKpis(data.tenants, data.plans, data.platform, data.health);
  const alerts = buildAlerts(state);
  const samples = latestSamples(data.health);
  const healthRows = [...data.tenants]
    .sort((a, b) => {
      const rank = { down: 0, degraded: 1, healthy: 2 } as const;
      return rank[a.health] - rank[b.health] || a.name.localeCompare(b.name);
    })
    .slice(0, 7);

  const recentChanges = [...data.audit]
    .filter((e) => e.action.startsWith("subscription.") || e.action === "plan.change")
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, 6);

  return html`<div class="stack">
  <header class="pagehead">
    <div>
      <p class="eyebrow">${icon("overview", 14)} Platform operations</p>
      <h1>Good ${new Date().getHours() < 12 ? "morning" : new Date().getHours() < 17 ? "afternoon" : "evening"}, ${state.session?.name.split(" ")[0] ?? "operator"}.</h1>
      <p class="lede">
        ${data.tenants.length} client businesses on the platform ·
        ${k.activeSubscriptions} paying · ${k.trials} on trial · ${k.maintenanceActive} maintenance
        switch${k.maintenanceActive === 1 ? "" : "es"} in use. Last activity ${relative(data.audit[0]?.at ?? new Date().toISOString())}.
      </p>
    </div>
    <div class="pagehead__actions">
      <button class="btn btn--ghost" type="button" data-act="go" data-id="audit">${icon("audit", 16)} Audit log</button>
      <button class="btn btn--signal" type="button" data-act="modal-add-tenant">${icon("plus", 16)} Add client</button>
    </div>
  </header>

  <section class="kpigrid" aria-label="Key numbers">
    ${kpi({ label: "Client businesses", value: String(k.tenants), hint: `${k.healthDown} not syncing, ${k.healthDegraded} degraded`, tone: "neutral", act: "go", id: "tenants" })}
    ${kpi({ label: "Active subscriptions", value: String(k.activeSubscriptions), hint: `${ugx(k.mrrUgx)} recurring monthly`, tone: "ok", act: "go", id: "billing" })}
    ${kpi({ label: "On trial", value: String(k.trials), hint: `${k.expiringSoon} trials or renewals inside 14 days`, tone: "info", act: "go", id: "billing" })}
    ${kpi({ label: "Grace period", value: String(k.grace), hint: "Open, but the clock is running", tone: "warn", act: "go", id: "billing" })}
    ${kpi({ label: "Suspended / expired", value: `${k.suspended} / ${k.expired}`, hint: `${k.cancelled} cancelled`, tone: "danger", act: "go", id: "billing" })}
    ${kpi({ label: "Maintenance switches", value: String(k.maintenanceActive), hint: data.platform.active ? "Platform window is live" : "No platform window", tone: data.platform.active ? "danger" : "neutral", act: "go", id: "maintenance" })}
  </section>

  <div class="grid grid--2-1">
    ${panel({
      title: "Needs attention",
      subtitle: `${alerts.length} item${alerts.length === 1 ? "" : "s"} ranked by cost of ignoring`,
      actions: html`<button class="btn btn--ghost btn--sm" type="button" data-act="go" data-id="billing">Open billing</button>`,
      body: alerts.length
        ? html`<ul class="alerts">
            ${alerts.map(
              (alert) => html`<li>
                <button class="alert alert--${alert.tone}" type="button"
                  data-act="${alert.tenantId ? "tenant-open" : alert.action}"
                  data-id="${alert.tenantId ?? alert.screenId ?? ""}">
                  <span class="alert__mark">${icon(alert.tone === "danger" ? "alert" : alert.tone === "warn" ? "clock" : "pulse", 16)}</span>
                  <span class="alert__text">
                    <strong>${alert.title}</strong>
                    <small>${alert.detail}</small>
                  </span>
                  ${icon("arrow", 15)}
                </button>
              </li>`,
            )}
          </ul>`
        : emptyState({
            title: "Nothing is on fire",
            body: "No failed syncs, no trial about to lapse, no grace period running out. Enjoy the quiet.",
            compact: true,
          }),
    })}

    ${panel({
      title: "Platform",
      subtitle: "The switches every spoke obeys",
      body: html`<div class="platformbox ${data.platform.active ? "is-on" : ""}">
        <div class="platformbox__head">
          <span class="beacon ${data.platform.active ? "beacon--on" : ""}">${icon("pulse", 15)} ${data.platform.active ? "Window live" : "Normal"}</span>
          <button class="btn btn--ghost btn--sm" type="button" data-act="go" data-id="maintenance">Manage</button>
        </div>
        <h3>${data.platform.title}</h3>
        <p>${data.platform.message}</p>
        <dl class="mini">
          <div><dt>Mode</dt><dd>${data.platform.readOnly ? "Read-only" : "Blocked"}</dd></div>
          <div><dt>Admin preview</dt><dd>${data.platform.allowAdminPreview ? "Allowed" : "Off"}</dd></div>
          <div><dt>Ends</dt><dd>${data.platform.endsAt ? dateTime(data.platform.endsAt) : "Open-ended"}</dd></div>
        </dl>
        <p class="fineprint">Set by ${data.platform.updatedBy}, ${relative(data.platform.updatedAt)}.</p>
      </div>
      <div class="quicklinks">
        <button type="button" data-act="go" data-id="contract">${icon("contract", 16)} Sync contract</button>
        <button type="button" data-act="go" data-id="audit">${icon("audit", 16)} Audit log</button>
        <button type="button" data-act="go" data-id="settings">${icon("settings", 16)} Settings</button>
      </div>`,
    })}
  </div>

  <div class="grid grid--2">
    ${panel({
      title: "Spoke health",
      subtitle: "Newest heartbeat first — click a row to inspect the account",
      actions: html`<button class="btn btn--ghost btn--sm" type="button" data-act="go" data-id="tenants">All clients</button>`,
      body: html`<div class="healthlist">
        ${healthRows.map((t) => tenantHealthRow(t, samples.get(t.id) ?? []))}
      </div>`,
    })}

    ${panel({
      title: "Recent subscription changes",
      subtitle: "Every one of these is also in the immutably-ordered audit log",
      body: recentChanges.length
        ? html`<ul class="timeline">
            ${recentChanges.map(
              (entry) => html`<li class="timeline__item timeline__item--${entry.action.includes("suspend") ? "danger" : entry.action.includes("grace") ? "warn" : "ok"}">
                <span class="timeline__dot"></span>
                <div>
                  <p class="timeline__title">${entry.summary}</p>
                  <p class="timeline__meta">
                    ${entry.tenantName ? html`<button class="link" type="button" data-act="tenant-open" data-id="${entry.tenantId ?? ""}">${entry.tenantName}</button> · ` : ""}
                    ${ACTION_LABEL[entry.action]} · ${entry.operatorName} · ${relative(entry.at)}
                  </p>
                </div>
              </li>`,
            )}
          </ul>`
        : emptyState({ title: "No subscription movement yet", body: "Trials, renewals and suspensions will appear here as they happen.", compact: true }),
    })}
  </div>

  <div class="grid grid--1-2">
    ${panel({
      title: "Plan mix",
      subtitle: "Where the revenue actually comes from",
      body: html`<ul class="planmix">
        ${data.plans.map((plan) => {
          const count = data.tenants.filter((t) => t.planId === plan.id).length;
          const share = data.tenants.length ? Math.round((count / data.tenants.length) * 100) : 0;
          return html`<li>
            <div class="planmix__top">
              <span>${tierBadge(plan)}</span>
              <span class="mono">${count} · ${ugx(plan.priceUgx)}/${plan.interval === "yearly" ? "yr" : "mo"}</span>
            </div>
            <div class="bar"><i style="width:${share}%"></i></div>
            <small>${share}% of clients · ${plan.branchLimit} branches · ${plan.seatLimit} seats</small>
          </li>`;
        })}
      </ul>`,
    })}

    ${panel({
      title: "Platform activity",
      subtitle: "Heartbeats, suspensions and contract checks",
      body: html`<ul class="feed">
        ${data.events
          .slice()
          .sort((a, b) => b.at.localeCompare(a.at))
          .slice(0, 7)
          .map(
            (event) => html`<li class="feed__item feed__item--${event.severity}">
              <span class="feed__dot"></span>
              <div>
                <p>${event.message}</p>
                <small>${event.tenantId ? html`<button class="link" type="button" data-act="tenant-open" data-id="${event.tenantId}">${data.tenants.find((t) => t.id === event.tenantId)?.name ?? "Client"}</button> · ` : ""}${dateTime(event.at)}</small>
              </div>
            </li>`,
          )}
      </ul>`,
    })}
  </div>
</div>`;
}
