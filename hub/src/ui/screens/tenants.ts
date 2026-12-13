/**
 * The spoke registry and the tenant inspector.
 *
 * The directory is a table on a desk monitor and cards on a phone; the inspector
 * is a drawer that opens over either, because a support agent on a call needs the
 * client's record *and* the list behind it, not a page they have to navigate back
 * from.
 */
import type { Feature, OperatorRole, Plan, Tenant } from "../../types";
import {
  ACTION_LABEL,
  billingLine,
  can,
  daysUntil,
  dateTime,
  districtsOf,
  effectiveFeatures,
  isTrading,
  maintenanceFor,
  planOf,
  relative,
  searchTenants,
  shortDate,
  ugx,
  usageOf,
} from "../../core/hub";
import { FEATURES } from "../../types";
import type { HubState } from "../../state/store";
import { html, type Raw } from "../dom";
import {
  emptyState,
  FEATURE_HINT,
  FEATURE_LABEL,
  featureChip,
  healthBadge,
  icon,
  selectField,
  statusBadge,
  textareaField,
  tierBadge,
} from "../components";

const CATEGORY_LABEL: Record<Tenant["category"], string> = {
  retail: "Retail",
  pharmacy: "Pharmacy",
  hardware: "Hardware",
  boutique: "Boutique",
  wholesale: "Wholesale",
  agro_inputs: "Agro inputs",
  food_beverage: "Food & beverage",
  salon: "Salon & spa",
  workshop: "Workshop",
  momo_agent: "MoMo agent",
  hybrid: "Hybrid",
};

const renewalCell = (tenant: Tenant): Raw => {
  const days = daysUntil(tenant.renewalAt);
  if (tenant.status === "cancelled") return html`<span class="muted">—</span>`;
  if (days === null) return html`<span class="muted">—</span>`;
  const tone = days < 0 ? "danger" : days <= 7 ? "warn" : days <= 21 ? "info" : "muted";
  const label =
    tenant.status === "trial"
      ? `trial · ${Math.max(days, 0)}d`
      : tenant.status === "grace_period"
        ? `grace · ${Math.max(days, 0)}d`
        : days < 0
          ? `overdue ${Math.abs(days)}d`
          : `${shortDate(tenant.renewalAt)} · ${days}d`;
  return html`<span class="tag tag--${tone}">${label}</span>`;
};

function usageCell(tenant: Tenant, plan: Plan | null): Raw {
  const usage = usageOf(tenant, plan);
  return html`<span class="mono small">
    <span class="${usage.atSeatLimit ? "over" : ""}">${usage.seats}</span>
    <span class="sep">seats</span>
    <span class="${usage.atBranchLimit ? "over" : ""}">${usage.branches}</span>
    <span class="sep">br</span>
  </span>`;
}

/* -------------------------------------------------------------------------- */
/*  Directory                                                                 */
/* -------------------------------------------------------------------------- */

export function renderTenants(state: HubState): Raw {
  const data = state.data;
  if (!data) return emptyState({ title: "No registry", body: "The Hub has no clients loaded." });
  const filter = state.ui.filter;
  const rows = searchTenants(data.tenants, filter, data.plans);
  const canCreate = can(state.session?.role, "tenant.create");
  const districts = districtsOf(data.tenants);
  const filtered =
    (filter.q ?? "") !== "" ||
    (filter.status ?? "all") !== "all" ||
    (filter.planId ?? "all") !== "all" ||
    (filter.health ?? "all") !== "all" ||
    (filter.district ?? "all") !== "all" ||
    (filter.maintenance ?? "all") !== "all" ||
    (filter.sync ?? "all") !== "all" ||
    (filter.usage ?? "all") !== "all";

  return html`<div class="stack">
  <header class="pagehead">
    <div>
      <p class="eyebrow">${icon("store", 14)} Spoke registry</p>
      <h1>Customers</h1>
      <p class="lede">Every business the platform serves. Open a row to supervise its plan, modules and access.</p>
    </div>
    <div class="pagehead__actions">
      <button class="btn btn--ghost" type="button" data-act="export-tenants">${icon("download", 16)} Export CSV</button>
      ${canCreate
        ? html`<button class="btn btn--signal" type="button" data-act="modal-add-tenant">${icon("plus", 16)} Add client</button>`
        : html`<button class="btn btn--ghost" type="button" data-act="role-explain" data-id="tenant.create">${icon("lock", 16)} Read-only role</button>`}
    </div>
  </header>

  <div class="toolbar">
    <label class="searchbox">
      ${icon("search", 16)}
      <input type="search" name="q" data-bind="tenant-q" placeholder="Name, owner, account number, phone, district…" value="${filter.q ?? ""}" aria-label="Search clients" />
    </label>
    ${selectField({
      label: "Status",
      name: "status",
      value: filter.status ?? "all",
      wide: false,
      options: [
        { value: "all", label: "Any status" },
        { value: "trading", label: "Trading (active, trial, grace)" },
        { value: "active", label: "Active" },
        { value: "trial", label: "Trial" },
        { value: "grace_period", label: "Grace period" },
        { value: "suspended", label: "Suspended" },
        { value: "expired", label: "Expired" },
        { value: "cancelled", label: "Cancelled" },
        { value: "attention", label: "Needs attention" },
      ],
    })}
    ${selectField({
      label: "Plan",
      name: "planId",
      value: filter.planId ?? "all",
      options: [{ value: "all", label: "Any plan" }, ...data.plans.map((p) => ({ value: p.id, label: p.name }))],
    })}
    ${selectField({
      label: "Health",
      name: "health",
      value: filter.health ?? "all",
      options: [
        { value: "all", label: "Any health" },
        { value: "healthy", label: "Healthy" },
        { value: "degraded", label: "Degraded" },
        { value: "down", label: "Offline" },
      ],
    })}
    ${selectField({
      label: "District",
      name: "district",
      value: filter.district ?? "all",
      options: [{ value: "all", label: "Any district" }, ...districts.map((d) => ({ value: d, label: d }))],
    })}
    ${selectField({
      label: "Maintenance",
      name: "maintenance",
      value: filter.maintenance ?? "all",
      options: [
        { value: "all", label: "Any" },
        { value: "on", label: "Window open" },
        { value: "off", label: "No window" },
      ],
    })}
    ${filtered ? html`<button class="btn btn--ghost btn--sm toolbar__reset" type="button" data-act="clear-tenant-filters">Clear</button>` : ""}
  </div>

  <p class="resultline">
    <strong>${rows.length}</strong> of ${data.tenants.length} clients
    ${filtered ? html`· filtered` : ""}
    · ${rows.filter((t) => isTrading(t.status)).length} trading today
  </p>

  ${rows.length === 0
    ? emptyState({
        title: "No client matches that",
        body: "Try part of a business name, an account number like HAX-1042, the owner's phone, or clear the filters.",
        action: { label: "Clear filters", act: "clear-tenant-filters" },
      })
    : html`<div class="tablewrap">
      <table class="table">
        <thead>
          <tr>
            <th>Client</th>
            <th>Owner</th>
            <th>Plan</th>
            <th>Status</th>
            <th>Renewal</th>
            <th>Usage</th>
            <th>Last sync</th>
            <th>Health</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          ${rows.map((tenant) => {
            const plan = planOf(data.plans, tenant.planId);
            const maint = maintenanceFor(tenant, data.platform);
            return html`<tr class="row" data-act="tenant-open" data-id="${tenant.id}" tabindex="0" role="button" aria-label="Inspect ${tenant.name}">
              <td>
                <div class="cellname">
                  <span class="avatar avatar--sm">${tenant.name.slice(0, 2).toUpperCase()}</span>
                  <span>
                    <strong>${tenant.name}</strong>
                    <small><span class="mono">${tenant.accountNo}</span> · ${CATEGORY_LABEL[tenant.category]} · ${tenant.district}</small>
                  </span>
                </div>
              </td>
              <td>
                <div class="cellstack">
                  <span>${tenant.ownerName}</span>
                  <small class="mono">${tenant.ownerPhone}</small>
                </div>
              </td>
              <td>${tierBadge(plan)}</td>
              <td>
                ${statusBadge(tenant.status)}
                ${maint.active ? html`<span class="tag tag--danger">${icon("lock", 12)} ${maint.readOnly ? "read-only" : "locked"}</span>` : ""}
              </td>
              <td>${renewalCell(tenant)}</td>
              <td>${usageCell(tenant, plan)}</td>
              <td><span class="cellstack"><span class="mono small">${relative(tenant.lastSyncAt)}</span></span></td>
              <td>${healthBadge(tenant.health)}</td>
              <td class="cellgo">${icon("arrow", 15)}</td>
            </tr>`;
          })}
        </tbody>
      </table>
    </div>`}

  <div class="cards">
    ${rows.map((tenant) => {
      const plan = planOf(data.plans, tenant.planId);
      const maint = maintenanceFor(tenant, data.platform);
      return html`<button class="clientcard" type="button" data-act="tenant-open" data-id="${tenant.id}">
        <span class="clientcard__top">
          <span class="clientcard__name">
            <strong>${tenant.name}</strong>
            <small class="mono">${tenant.accountNo} · ${tenant.district}</small>
          </span>
          ${statusBadge(tenant.status)}
        </span>
        <span class="clientcard__meta">
          <span>${tierBadge(plan)}</span>
          ${renewalCell(tenant)}
          ${healthBadge(tenant.health)}
          ${maint.active ? html`<span class="tag tag--danger">${maint.readOnly ? "read-only" : "locked"}</span>` : ""}
        </span>
        <span class="clientcard__foot">
          <span>${tenant.ownerName}</span>
          <span class="mono">${usageCell(tenant, plan)}</span>
          ${icon("arrow", 15)}
        </span>
      </button>`;
    })}
  </div>
</div>`;
}

/* -------------------------------------------------------------------------- */
/*  Inspector                                                                 */
/* -------------------------------------------------------------------------- */

function entitlementRow(
  tenant: Tenant,
  plan: Plan | null,
  feature: Feature,
  role: OperatorRole | undefined,
): Raw {
  const inPlan = plan?.features.includes(feature) ?? false;
  const granted = tenant.entitlements.granted.includes(feature);
  const revoked = tenant.entitlements.revoked.includes(feature);
  const on = inPlan ? !revoked : granted;
  const mode = granted ? "granted" : revoked ? "revoked" : inPlan ? "plan" : "off";
  const editable = can(role, "entitlement.change");

  return html`<div class="entrow ${on ? "is-on" : "is-off"}">
    <div class="entrow__label">
      <span class="entrow__title">${FEATURE_LABEL[feature]} ${featureChip(feature, mode === "granted" ? "granted" : mode === "revoked" ? "revoked" : "plan")}</span>
      <span class="entrow__hint">${FEATURE_HINT[feature]}${inPlan ? " · included in the plan" : " · not in the plan"}</span>
    </div>
    ${editable
      ? html`<div class="entrow__controls">
          ${!inPlan
            ? html`<button class="mini ${granted ? "is-active" : ""}" type="button" data-act="entitle-grant" data-id="${tenant.id}" data-feature="${feature}"
                title="Grant this feature as a per-client exception">${icon(granted ? "check" : "plus", 13)} Grant</button>`
            : html`<button class="mini ${revoked ? "is-active mini--danger" : ""}" type="button" data-act="entitle-revoke" data-id="${tenant.id}" data-feature="${feature}"
                title="Take this feature away from this client">${icon(revoked ? "check" : "close", 13)} ${revoked ? "Revoked" : "Revoke"}</button>`}
          ${!inPlan && granted
            ? html`<button class="mini" type="button" data-act="entitle-unset" data-id="${tenant.id}" data-feature="${feature}">Clear</button>`
            : ""}
          ${inPlan && revoked
            ? html`<button class="mini" type="button" data-act="entitle-unset" data-id="${tenant.id}" data-feature="${feature}">Restore</button>`
            : ""}
        </div>`
      : html`<span class="badge badge--${on ? "ok" : "muted"}">${on ? "On" : "Off"}</span>`}
  </div>`;
}

export function renderInspector(state: HubState): Raw {
  const data = state.data;
  const id = state.ui.tenantId;
  if (!data || !id) return html``;
  const tenant = data.tenants.find((t) => t.id === id);
  if (!tenant) return html``;
  const plan = planOf(data.plans, tenant.planId);
  const maint = maintenanceFor(tenant, data.platform);
  const usage = usageOf(tenant, plan);
  const history = data.audit
    .filter((e) => e.tenantId === tenant.id)
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, 6);
  const days = daysUntil(tenant.renewalAt);
  const role = state.session?.role;

  return html`<aside class="drawer" aria-label="Client inspector: ${tenant.name}">
  <div class="drawer__scrim" data-act="tenant-close"></div>
  <div class="drawer__panel" role="dialog" aria-modal="true">
    <header class="drawer__head">
      <div class="drawer__title">
        <span class="avatar avatar--lg">${tenant.name.slice(0, 2).toUpperCase()}</span>
        <div>
          <p class="eyebrow">${tenant.accountNo} · ${CATEGORY_LABEL[tenant.category]} · ${tenant.district}</p>
          <h2>${tenant.name}</h2>
          <div class="drawer__badges">
            ${statusBadge(tenant.status)}
            ${tierBadge(plan)}
            ${healthBadge(tenant.health, tenant.syncLatencyMs)}
            ${maint.active ? html`<span class="tag tag--danger">${icon("lock", 12)} ${maint.readOnly ? "read-only window" : "shop locked"}</span>` : ""}
          </div>
        </div>
      </div>
      <button class="iconbtn" type="button" data-act="tenant-close" aria-label="Close inspector">${icon("close", 20)}</button>
    </header>

    <div class="drawer__actions">
      <button class="btn btn--ghost btn--sm" type="button" data-act="modal-edit-tenant" data-id="${tenant.id}">${icon("building", 15)} Edit profile</button>
      <button class="btn btn--ghost btn--sm" type="button" data-act="modal-change-plan" data-id="${tenant.id}">${icon("billing", 15)} Change plan</button>
      <button class="btn btn--ghost btn--sm" type="button" data-act="modal-maintenance" data-id="${tenant.id}">${icon("maintenance", 15)} ${maint.active ? "Edit window" : "Maintenance"}</button>
      ${tenant.status === "suspended" || tenant.status === "expired" || tenant.status === "cancelled"
        ? html`<button class="btn btn--signal btn--sm" type="button" data-act="confirm-reactivate" data-id="${tenant.id}">${icon("refresh", 15)} Reactivate</button>`
        : html`<button class="btn btn--danger btn--sm" type="button" data-act="modal-suspend" data-id="${tenant.id}">${icon("lock", 15)} Suspend</button>`}
    </div>

    <div class="drawer__body">
      <section class="dsec">
        <h3>Subscription</h3>
        <div class="dsec__card">
          <div class="billinghead">
            <div>
              <p class="billinghead__plan">${plan ? ugx(plan.priceUgx) : "—"}<small>/${plan?.interval === "yearly" ? "year" : "month"}</small></p>
              <p class="billinghead__line">${billingLine(tenant, plan)}</p>
            </div>
            ${days !== null && tenant.status === "active"
              ? html`<span class="tag tag--${days <= 7 ? "warn" : "muted"}">${days} days to renewal</span>`
              : ""}
          </div>
          <dl class="dgrid">
            <div><dt>Billing started</dt><dd>${shortDate(tenant.billingStartedAt)}</dd></div>
            <div><dt>Next renewal</dt><dd>${shortDate(tenant.renewalAt)}</dd></div>
            <div><dt>Trial ends</dt><dd>${tenant.trialEndsAt ? shortDate(tenant.trialEndsAt) : "—"}</dd></div>
            <div><dt>Grace until</dt><dd>${tenant.graceUntil ? dateTime(tenant.graceUntil) : "—"}</dd></div>
            <div><dt>Suspended</dt><dd>${tenant.suspendedAt ? dateTime(tenant.suspendedAt) : "—"}</dd></div>
            <div><dt>Seats</dt><dd class="${usage.atSeatLimit ? "over" : ""}">${usage.seats}</dd></div>
            <div><dt>Branches</dt><dd class="${usage.atBranchLimit ? "over" : ""}">${usage.branches}</dd></div>
            <div><dt>Plan version</dt><dd class="mono">v${plan?.version ?? 0}</dd></div>
          </dl>
          ${tenant.suspendedReason
            ? html`<p class="notice notice--danger">${icon("alert", 15)} Suspended: ${tenant.suspendedReason}</p>`
            : ""}
          <div class="btnrow">
            ${tenant.status === "trial"
              ? html`<button class="btn btn--ghost btn--sm" type="button" data-act="modal-trial" data-id="${tenant.id}">${icon("clock", 15)} Extend trial</button>
                  <button class="btn btn--signal btn--sm" type="button" data-act="confirm-activate" data-id="${tenant.id}">${icon("check", 15)} Convert to paid</button>`
              : ""}
            ${["active", "trial", "suspended", "expired", "cancelled"].includes(tenant.status)
              ? html`<button class="btn btn--ghost btn--sm" type="button" data-act="modal-grace" data-id="${tenant.id}">${icon("clock", 15)} Grant grace</button>`
              : ""}
            ${tenant.status === "grace_period"
              ? html`<button class="btn btn--signal btn--sm" type="button" data-act="confirm-renew" data-id="${tenant.id}">${icon("check", 15)} Renew now</button>`
              : ""}
            ${tenant.status !== "cancelled"
              ? html`<button class="btn btn--quiet btn--sm" type="button" data-act="modal-cancel" data-id="${tenant.id}">Cancel</button>`
              : ""}
          </div>
        </div>
      </section>

      <section class="dsec">
        <h3>Entitlements <span class="dsec__count">${effectiveFeatures(tenant, plan).length} of ${FEATURES.length} on</span></h3>
        <p class="dsec__hint">
          The plan sets the baseline; exceptions here travel in the client's next sync payload.
          ${tenant.entitlements.granted.length + tenant.entitlements.revoked.length > 0
            ? html`<strong>${tenant.entitlements.granted.length} granted, ${tenant.entitlements.revoked.length} revoked.</strong>`
            : "No exceptions right now."}
        </p>
        <div class="entlist">
          ${FEATURES.map((feature) => entitlementRow(tenant, plan, feature, role))}
        </div>
      </section>

      <section class="dsec">
        <h3>Maintenance</h3>
        <div class="dsec__card">
          ${maint.active
            ? html`<p class="notice notice--warn">${icon("lock", 15)}
                <span><strong>${maint.title}</strong> — ${maintScopeText(maint.scope)}, ${maint.readOnly ? "read-only" : "writes blocked"}${maint.endsAt ? `, ends ${dateTime(maint.endsAt)}` : ", no end set"}.</span>
              </p>
              <p class="quotemsg">“${maint.message}”</p>
              <div class="btnrow">
                <button class="btn btn--ghost btn--sm" type="button" data-act="confirm-maintenance-off" data-id="${tenant.id}">${icon("check", 15)} End window now</button>
                <button class="btn btn--ghost btn--sm" type="button" data-act="modal-maintenance" data-id="${tenant.id}">Edit window</button>
              </div>`
            : tenant.maintenance?.enabled
              ? html`<p class="notice notice--info">${icon("clock", 15)} A window is configured but not active right now (${shortDate(tenant.maintenance.startsAt)} → ${tenant.maintenance.endsAt ? shortDate(tenant.maintenance.endsAt) : "open"}).</p>
                <div class="btnrow">
                  <button class="btn btn--ghost btn--sm" type="button" data-act="modal-maintenance" data-id="${tenant.id}">Edit window</button>
                  <button class="btn btn--quiet btn--sm" type="button" data-act="confirm-maintenance-off" data-id="${tenant.id}">Remove</button>
                </div>`
              : html`<p class="muted">No window. The shop is open and writable, subject to the platform switch.</p>
                <button class="btn btn--ghost btn--sm" type="button" data-act="modal-maintenance" data-id="${tenant.id}">${icon("plus", 15)} Schedule a window</button>`}
          <p class="fineprint">Updated by ${tenant.maintenance?.updatedBy ?? "—"}${tenant.maintenance ? `, ${relative(tenant.maintenance.updatedAt)}` : ""}.</p>
        </div>
      </section>

      <section class="dsec">
        <h3>Sync & contract</h3>
        <div class="dsec__card">
          <dl class="dgrid">
            <div><dt>Last sync</dt><dd>${relative(tenant.lastSyncAt)}</dd></div>
            <div><dt>Latency</dt><dd class="mono">${tenant.syncLatencyMs} ms</dd></div>
            <div><dt>Health</dt><dd>${healthBadge(tenant.health)}</dd></div>
            <div><dt>Last active</dt><dd>${relative(tenant.lastActiveAt)}</dd></div>
          </dl>
          <div class="btnrow">
            <button class="btn btn--ghost btn--sm" type="button" data-act="view-payload" data-id="${tenant.id}">${icon("contract", 15)} View payload</button>
            <button class="btn btn--ghost btn--sm" type="button" data-act="contract-test" data-id="${tenant.id}">${icon("pulse", 15)} Test now</button>
            <button class="btn btn--quiet btn--sm" type="button" data-act="tenant-audit" data-id="${tenant.id}">${icon("audit", 15)} Full audit</button>
          </div>
        </div>
      </section>

      <section class="dsec">
        <h3>Notes</h3>
        <form class="notebox" data-form="tenant-notes" data-id="${tenant.id}">
          ${textareaField({ label: "Internal notes (never shown to the client)", name: "notes", value: tenant.notes, rows: 3, wide: true })}
          <button class="btn btn--ghost btn--sm" type="submit" ${can(role, "tenant.update") ? "" : html`disabled`}>Save notes</button>
        </form>
        <p class="fineprint">Added ${shortDate(tenant.createdAt)} · ${tenant.ownerEmail}</p>
      </section>

      <section class="dsec">
        <h3>Recent activity</h3>
        ${history.length
          ? html`<ul class="minihistory">
              ${history.map(
                (entry) => html`<li>
                  <span class="dot dot--${entry.action.includes("suspend") ? "danger" : entry.action.includes("grace") ? "warn" : "ok"}"></span>
                  <div>
                    <p>${entry.summary}</p>
                    <small>${ACTION_LABEL[entry.action]} · ${entry.operatorName} · ${relative(entry.at)}</small>
                  </div>
                  <button class="iconbtn iconbtn--sm" type="button" data-act="audit-detail" data-id="${entry.id}" aria-label="Audit detail">${icon("arrow", 14)}</button>
                </li>`,
              )}
            </ul>`
          : html`<p class="muted">No recorded actions on this client yet.</p>`}
      </section>

      <section class="dsec dsec--danger">
        <h3>Danger zone</h3>
        <p class="muted">Suspension keeps the data and blocks the shop. Cancellation ends the contract; records stay for 90 days.</p>
        <div class="btnrow">
          ${tenant.status !== "suspended" && tenant.status !== "cancelled"
            ? html`<button class="btn btn--danger btn--sm" type="button" data-act="modal-suspend" data-id="${tenant.id}">Suspend access</button>`
            : ""}
          ${tenant.status !== "cancelled"
            ? html`<button class="btn btn--danger btn--sm" type="button" data-act="modal-cancel" data-id="${tenant.id}">Cancel subscription</button>`
            : ""}
        </div>
      </section>
    </div>
  </div>
</aside>`;
}

function maintScopeText(scope: string): string {
  if (scope === "platform") return "platform-wide";
  if (scope === "feature") return "selected features";
  return "this shop";
}
