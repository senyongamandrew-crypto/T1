/**
 * The money desk: what each plan is worth, who is paying, who is late, and the
 * handful of actions a support agent is allowed to take on a call.
 */
import type { SubscriptionStatus, Tenant } from "../../types";
import {
  can,
  computeKpis,
  daysUntil,
  isTrading,
  planOf,
  relative,
  shortDate,
  STATUS_LABEL,
  ugx,
  usageOf,
} from "../../core/hub";
import type { BillingTab, HubState } from "../../state/store";
import { cls, html, Raw } from "../dom";
import { emptyState, icon, panel, statusBadge, tierBadge } from "../components";

const TABS: { id: BillingTab; label: string; hint: string }[] = [
  { id: "attention", label: "Needs action", hint: "Grace, suspension, lapsed and trials about to end" },
  { id: "active", label: "Active", hint: "Paying and trading" },
  { id: "trial", label: "Trial", hint: "Inside the free window" },
  { id: "grace_period", label: "Grace", hint: "Open, but late" },
  { id: "suspended", label: "Suspended", hint: "Blocked by us or at the owner's request" },
  { id: "expired", label: "Expired", hint: "Lapsed without a cancellation" },
  { id: "cancelled", label: "Cancelled", hint: "Left the platform" },
];

export function inTab(tenant: Tenant, tab: BillingTab): boolean {
  if (tab === "attention") {
    if (["grace_period", "suspended", "expired"].includes(tenant.status)) return true;
    if (tenant.status === "trial") {
      const left = daysUntil(tenant.trialEndsAt);
      return left !== null && left <= 7;
    }
    return false;
  }
  return tenant.status === (tab as SubscriptionStatus);
}

function row(tenant: Tenant, state: HubState): Raw {
  const data = state.data!;
  const plan = planOf(data.plans, tenant.planId);
  const days = daysUntil(tenant.renewalAt);
  const usage = usageOf(tenant, plan);
  const role = state.session?.role;
  const canSuspend = can(role, "subscription.suspend");

  return html`<tr class="row" data-act="tenant-open" data-id="${tenant.id}" tabindex="0" role="button">
  <td>
    <div class="cellname">
      <span class="avatar avatar--sm">${tenant.name.slice(0, 2).toUpperCase()}</span>
      <span>
        <strong>${tenant.name}</strong>
        <small class="mono">${tenant.accountNo} · ${tenant.ownerName}</small>
      </span>
    </div>
  </td>
  <td>${tierBadge(plan)}<small class="mono block">${plan ? `${ugx(plan.priceUgx)}/${plan.interval === "yearly" ? "yr" : "mo"}` : "—"}</small></td>
  <td>${statusBadge(tenant.status)}</td>
  <td>
    <div class="cellstack">
      <span>${shortDate(tenant.renewalAt)}</span>
      <small>${tenant.status === "trial" ? "trial ends" : tenant.status === "grace_period" ? "grace ends" : "renews"}${
        days !== null ? ` · ${days >= 0 ? `${days}d left` : `${Math.abs(days)}d late`}` : ""
      }</small>
    </div>
  </td>
  <td><span class="mono small ${usage.atSeatLimit ? "over" : ""}">${usage.seats}</span> <span class="muted small">/ ${usage.branches} br</span></td>
  <td class="cellactions" data-stop="1">
    ${tenant.status === "trial"
      ? html`<button class="mini" type="button" data-act="modal-trial" data-id="${tenant.id}">+7 days</button>
          <button class="mini mini--go" type="button" data-act="confirm-activate" data-id="${tenant.id}">Convert</button>`
      : ""}
    ${["active", "grace_period", "expired", "suspended", "cancelled"].includes(tenant.status)
      ? html`<button class="mini mini--go" type="button" data-act="confirm-renew" data-id="${tenant.id}">Renew</button>`
      : ""}
    ${canSuspend && tenant.status !== "suspended" && tenant.status !== "cancelled"
      ? html`<button class="mini mini--danger" type="button" data-act="modal-suspend" data-id="${tenant.id}">Suspend</button>`
      : ""}
    <button class="mini" type="button" data-act="tenant-open" data-id="${tenant.id}">Open</button>
  </td>
</tr>`;
}

export function renderBilling(state: HubState): Raw {
  const data = state.data;
  if (!data) return emptyState({ title: "No billing data", body: "Load the registry first." });
  const k = computeKpis(data.tenants, data.plans, data.platform, data.health);
  const tab = state.ui.billingTab;
  const rows = data.tenants
    .filter((t) => inTab(t, tab))
    .sort((a, b) => {
      const rank = ["suspended", "expired", "grace_period", "trial", "active", "cancelled"];
      return rank.indexOf(a.status) - rank.indexOf(b.status) || a.name.localeCompare(b.name);
    });
  const founder = can(state.session?.role, "plan.update");

  return html`<div class="stack">
  <header class="pagehead">
    <div>
      <p class="eyebrow">${icon("billing", 14)} Subscriptions</p>
      <h1>Plans &amp; billing</h1>
      <p class="lede">Tiers, prices and the state of every contract. Renewals are arithmetic here; suspensions are decisions with a reason attached.</p>
    </div>
    <div class="pagehead__actions">
      <button class="btn btn--ghost" type="button" data-act="export-billing">${icon("download", 16)} Export this view</button>
      ${founder
        ? html`<button class="btn btn--signal" type="button" data-act="modal-new-plan">${icon("plus", 16)} New plan</button>`
        : html`<button class="btn btn--ghost" type="button" data-act="role-explain" data-id="plan.update">${icon("lock", 16)} Plans are founder-only</button>`}
    </div>
  </header>

  <section class="billingstrip">
    <div class="billingstrip__cell"><span>Recurring monthly</span><strong>${ugx(k.mrrUgx)}</strong><small>${k.activeSubscriptions} paying clients</small></div>
    <div class="billingstrip__cell"><span>Active</span><strong>${k.activeSubscriptions}</strong><small>${data.tenants.filter((t) => t.status === "active").length} contracts in good standing</small></div>
    <div class="billingstrip__cell billingstrip__cell--info"><span>Trial</span><strong>${k.trials}</strong><small>${k.expiringSoon} inside 14 days of a decision</small></div>
    <div class="billingstrip__cell billingstrip__cell--warn"><span>Grace</span><strong>${k.grace}</strong><small>still trading, still unpaid</small></div>
    <div class="billingstrip__cell billingstrip__cell--danger"><span>Suspended</span><strong>${k.suspended}</strong><small>${k.expired} expired · ${k.cancelled} cancelled</small></div>
  </section>

  <section class="planwall" aria-label="Plan catalogue">
    ${data.plans.map((plan) => {
      const tenants = data.tenants.filter((t) => t.planId === plan.id);
      const revenue = tenants.filter((t) => isTrading(t.status)).length * plan.priceUgx;
      return html`<article class="plancard plancard--${plan.tier}">
        <header>
          <div>
            <p class="eyebrow">${tierBadge(plan)}</p>
            <h2>${plan.name}</h2>
          </div>
          <span class="tag tag--muted mono">v${plan.version}</span>
        </header>
        <p class="plancard__price">${ugx(plan.priceUgx)}<small>/${plan.interval === "yearly" ? "year" : "month"}</small></p>
        <ul class="plancard__limits">
          <li>${icon("building", 14)} ${plan.branchLimit} branch${plan.branchLimit === 1 ? "" : "es"}</li>
          <li>${icon("store", 14)} ${plan.seatLimit} seats</li>
          <li>${icon("clock", 14)} ${plan.trialDays}-day trial</li>
        </ul>
        <p class="plancard__notes">${plan.notes}</p>
        <div class="plancard__feats">
          ${plan.features.slice(0, 6).map((f) => html`<span class="chip chip--feature">${f.replace(/_/g, " ")}</span>`)}
          ${plan.features.length > 6 ? html`<span class="chip chip--feature">+${plan.features.length - 6}</span>` : ""}
        </div>
        <footer>
          <div class="plancard__usage">
            <strong>${tenants.length}</strong><span>client${tenants.length === 1 ? "" : "s"}</span>
            <small>${ugx(revenue)} gross/month if all pay</small>
          </div>
          ${founder
            ? html`<button class="btn btn--ghost btn--sm" type="button" data-act="modal-edit-plan" data-id="${plan.id}">Edit</button>`
            : ""}
        </footer>
        <p class="fineprint">Updated ${relative(plan.updatedAt)} by the founder.</p>
      </article>`;
    })}
    ${founder
      ? html`<button class="plancard plancard--new" type="button" data-act="modal-new-plan">
          <span class="plancard__plus">${icon("plus", 22)}</span>
          <strong>Add a plan</strong>
          <small>New tiers start as a copy of the nearest one — prices are never typed twice.</small>
        </button>`
      : ""}
  </section>

  <section class="panel panel--raised">
    <header class="panel__head">
      <div>
        <h2 class="panel__title">Subscription states</h2>
        <p class="panel__sub">${TABS.find((t) => t.id === tab)?.hint ?? ""}</p>
      </div>
      <div class="tabrow">
        ${TABS.map((t) => {
          const count = data.tenants.filter((tenant) => inTab(tenant, t.id)).length;
          return html`<button class="${cls("tab", tab === t.id && "is-active")}" type="button" data-act="billing-tab" data-id="${t.id}">
            ${t.label}<em>${count}</em>
          </button>`;
        })}
      </div>
    </header>
    <div class="panel__body">
      ${rows.length
        ? html`<div class="tablewrap">
            <table class="table">
              <thead>
                <tr><th>Client</th><th>Plan</th><th>Status</th><th>Renewal</th><th>Usage</th><th>Actions</th></tr>
              </thead>
              <tbody>${rows.map((tenant) => row(tenant, state))}</tbody>
            </table>
          </div>`
        : emptyState({
            title: `Nothing in ${STATUS_LABEL[tab as SubscriptionStatus] ?? "this state"}`,
            body: "Change the tab, or search the directory for the client you have on the phone.",
            compact: true,
            action: { label: "Open directory", act: "go", id: "tenants" },
          })}
    </div>
  </section>

  ${panel({
    title: "Due in the next 30 days",
    subtitle: "One line per renewal or trial expiry, soonest first",
    body: (() => {
      const due = data.tenants
        .map((t) => ({ t, d: daysUntil(t.status === "trial" ? t.trialEndsAt : t.renewalAt) }))
        .filter((x) => x.d !== null && x.d >= 0 && x.d <= 30 && x.t.status !== "cancelled")
        .sort((a, b) => (a.d ?? 0) - (b.d ?? 0));
      if (!due.length) return emptyState({ title: "A quiet month", body: "No trial or renewal falls due in the next 30 days.", compact: true });
      return html`<ul class="duelist">
        ${due.map(
          ({ t, d }) => html`<li>
            <button type="button" data-act="tenant-open" data-id="${t.id}">
              <span class="duelist__date"><strong>${shortDate(t.status === "trial" ? t.trialEndsAt : t.renewalAt)}</strong><small>${d}d</small></span>
              <span class="duelist__client"><strong>${t.name}</strong><small>${t.ownerName} · ${t.accountNo}</small></span>
              ${tierBadge(planOf(data.plans, t.planId))}
              ${statusBadge(t.status)}
              ${icon("arrow", 15)}
            </button>
          </li>`,
        )}
      </ul>`;
    })(),
  })}

  <p class="fineprint fineprint--pad">
    Export writes the current tab to CSV with the same figures the screen shows — no server round trip,
    no chance of a report disagreeing with the page it was taken from.
  </p>
</div>`;
}
