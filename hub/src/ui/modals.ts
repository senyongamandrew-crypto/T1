/**
 * Every dialog in one file: the forms, the confirmations, and the audit detail.
 *
 * Forms are plain HTML with a `data-form` name; `app.ts` reads the fields and
 * builds the command. That keeps validation in one place — `applyCommand` — so a
 * crafted DOM cannot save something the rules would refuse.
 */
import type { Feature, Tenant } from "../types";
import { FEATURES } from "../types";
import {
  ACTION_LABEL,
  addDays,
  dateTime,
  daysUntil,
  maintenanceFor,
  maintenanceScopeLabel,
  planOf,
  shortDate,
  ugx,
} from "../core/hub";
import type { HubState } from "../state/store";
import { html, Raw } from "./dom";
import {
  checkboxChip,
  FEATURE_LABEL,
  field,
  icon,
  modalShell,
  selectField,
  statusBadge,
  switchRow,
  textareaField,
} from "./components";

const localInput = (iso: string | null): string => {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

const CATEGORIES: { value: Tenant["category"]; label: string }[] = [
  { value: "retail", label: "Retail shop" },
  { value: "pharmacy", label: "Pharmacy" },
  { value: "hardware", label: "Hardware" },
  { value: "boutique", label: "Boutique" },
  { value: "wholesale", label: "Wholesale" },
  { value: "agro_inputs", label: "Agro inputs" },
  { value: "food_beverage", label: "Food & beverage" },
  { value: "salon", label: "Salon & spa" },
  { value: "workshop", label: "Workshop" },
  { value: "momo_agent", label: "MoMo agent" },
  { value: "hybrid", label: "Hybrid" },
];

const TONES: { value: "starter" | "growth" | "pro" | "custom"; label: string }[] = [
  { value: "starter", label: "Starter" },
  { value: "growth", label: "Growth" },
  { value: "pro", label: "Pro" },
  { value: "custom", label: "Custom / negotiated" },
];

function tenantOf(state: HubState, id: string | undefined): Tenant | null {
  return state.data?.tenants.find((t) => t.id === id) ?? null;
}

export function renderModal(state: HubState): Raw {
  const modal = state.ui.modal;
  const data = state.data;
  if (!data || modal.kind === "none") return html``;

  switch (modal.kind) {
    /* -------------------------------------------------------------------- */
    case "add-tenant": {
      const defaultPlan = data.plans.find((p) => p.tier === "starter") ?? data.plans[0];
      return modalShell({
        title: "Onboard a client",
        subtitle: "The account number is issued here, and the owner gets a trial or a paid contract.",
        size: "lg",
        body: html`<form class="formgrid" data-form="add-tenant" id="add-tenant-form">
          ${field({ label: "Business name", name: "name", required: true, placeholder: "e.g. Ntinda Hardware", wide: true })}
          ${selectField({ label: "Category", name: "category", value: "retail", options: CATEGORIES })}
          ${field({ label: "District", name: "district", required: true, value: "Kampala" })}
          ${field({ label: "Owner name", name: "ownerName", required: true, placeholder: "Who signs the contract" })}
          ${field({ label: "Owner phone", name: "ownerPhone", required: true, placeholder: "+256 7…", mono: true })}
          ${field({ label: "Owner email", name: "ownerEmail", type: "email", placeholder: "optional but useful for invoices", wide: true })}
          ${selectField({ label: "Plan", name: "planId", value: defaultPlan?.id ?? "", options: data.plans.map((p) => ({ value: p.id, label: `${p.name} — ${ugx(p.priceUgx)}/${p.interval === "yearly" ? "yr" : "mo"}` })) })}
          ${field({ label: "Seats in use", name: "seats", type: "number", value: 1, min: 1 })}
          ${field({ label: "Branches", name: "branches", type: "number", value: 1, min: 1 })}
          ${switchRow({ name: "startTrial", checked: true, title: "Start on a trial", hint: "Uses the plan's trial length; convert later from the inspector." })}
          ${textareaField({ label: "Internal note", name: "notes", rows: 2, wide: true, placeholder: "How they found us, who called them, anything the next agent should know" })}
        </form>`,
        footer: html`<button class="btn btn--ghost" type="button" data-act="modal-close">Cancel</button>
          <button class="btn btn--signal" type="submit" form="add-tenant-form">Create client</button>`,
      });
    }

    /* -------------------------------------------------------------------- */
    case "edit-tenant": {
      const tenant = tenantOf(state, modal.tenantId);
      if (!tenant) return html``;
      return modalShell({
        title: `Edit ${tenant.name}`,
        subtitle: `${tenant.accountNo} — contact details and internal notes`,
        size: "lg",
        body: html`<form class="formgrid" data-form="edit-tenant" data-id="${tenant.id}" id="edit-tenant-form">
          ${field({ label: "Business name", name: "name", value: tenant.name, required: true, wide: true })}
          ${selectField({ label: "Category", name: "category", value: tenant.category, options: CATEGORIES })}
          ${field({ label: "District", name: "district", value: tenant.district, required: true })}
          ${field({ label: "Owner name", name: "ownerName", value: tenant.ownerName, required: true })}
          ${field({ label: "Owner phone", name: "ownerPhone", value: tenant.ownerPhone, required: true, mono: true })}
          ${field({ label: "Owner email", name: "ownerEmail", value: tenant.ownerEmail, type: "email", wide: true })}
          ${field({ label: "Seats in use", name: "seats", value: tenant.seats.used, type: "number", min: 1 })}
          ${field({ label: "Branches", name: "branches", value: tenant.branches.used, type: "number", min: 1 })}
          ${textareaField({ label: "Internal notes", name: "notes", value: tenant.notes, rows: 3, wide: true })}
        </form>`,
        footer: html`<button class="btn btn--ghost" type="button" data-act="modal-close">Cancel</button>
          <button class="btn btn--signal" type="submit" form="edit-tenant-form">Save changes</button>`,
      });
    }

    /* -------------------------------------------------------------------- */
    case "change-plan": {
      const tenant = tenantOf(state, modal.tenantId);
      if (!tenant) return html``;
      const current = planOf(data.plans, tenant.planId);
      return modalShell({
        title: "Change plan",
        subtitle: `${tenant.name} is on ${current?.name ?? "no plan"}. Moving plans takes effect on the next sync.`,
        size: "lg",
        body: html`<form data-form="change-plan" data-id="${tenant.id}" id="change-plan-form">
          <div class="planpick">
            ${data.plans.map((plan) => {
              const delta = plan.priceUgx - (current?.priceUgx ?? 0);
              return html`<label class="planpick__row ${plan.id === tenant.planId ? "is-current" : ""}">
                <input type="radio" name="planId" value="${plan.id}" ${plan.id === tenant.planId ? "checked" : ""} />
                <span class="planpick__main">
                  <span class="planpick__name">${plan.name} ${plan.id === tenant.planId ? html`<span class="tag tag--muted">current</span>` : ""}</span>
                  <small>${plan.branchLimit} branches · ${plan.seatLimit} seats · ${plan.features.length} features · ${plan.trialDays}-day trial</small>
                </span>
                <span class="planpick__price">
                  ${ugx(plan.priceUgx)}<small>/${plan.interval === "yearly" ? "yr" : "mo"}</small>
                  ${delta !== 0 && plan.id !== tenant.planId
                    ? html`<em class="${delta > 0 ? "up" : "down"}">${delta > 0 ? "+" : "−"}${ugx(Math.abs(delta))}</em>`
                    : ""}
                </span>
              </label>`;
            })}
          </div>
          <p class="fineprint">
            Check the limits against this client's usage: ${tenant.seats.used} seats, ${tenant.branches.used} branches.
            A downgrade below usage is allowed but flagged, and the client keeps its data.
          </p>
        </form>`,
        footer: html`<button class="btn btn--ghost" type="button" data-act="modal-close">Cancel</button>
          <button class="btn btn--signal" type="submit" form="change-plan-form">Move plan</button>`,
      });
    }

    /* -------------------------------------------------------------------- */
    case "edit-plan":
    case "new-plan": {
      const plan = modal.kind === "edit-plan" ? data.plans.find((p) => p.id === modal.planId) : null;
      const isNew = modal.kind === "new-plan";
      return modalShell({
        title: isNew ? "New plan" : `Edit ${plan?.name ?? "plan"}`,
        subtitle: isNew
          ? "A new tier. Existing clients keep their plan until you move them."
          : `Saving bumps the plan to v${(plan?.version ?? 0) + 1}; every client on it refreshes on next sync.`,
        size: "lg",
        body: html`<form class="formgrid" data-form="plan-save" data-id="${plan?.id ?? ""}" id="plan-form">
          ${field({ label: "Plan name", name: "name", value: plan?.name ?? "", required: true })}
          ${selectField({ label: "Tier", name: "tier", value: plan?.tier ?? "starter", options: TONES })}
          ${field({ label: "Price (UGX)", name: "priceUgx", type: "number", value: plan?.priceUgx ?? 0, min: 0, step: 1000, mono: true, hint: "Whole shillings per interval" })}
          ${selectField({ label: "Interval", name: "interval", value: plan?.interval ?? "monthly", options: [{ value: "monthly", label: "Monthly" }, { value: "yearly", label: "Yearly" }] })}
          ${field({ label: "Branch limit", name: "branchLimit", type: "number", value: plan?.branchLimit ?? 1, min: 1 })}
          ${field({ label: "Seat limit", name: "seatLimit", type: "number", value: plan?.seatLimit ?? 3, min: 1 })}
          ${field({ label: "Trial days", name: "trialDays", type: "number", value: plan?.trialDays ?? 14, min: 0, max: 90 })}
          ${textareaField({ label: "What this plan is for", name: "notes", value: plan?.notes ?? "", rows: 2, wide: true })}
          <fieldset class="featureset">
            <legend>Features</legend>
            <div class="featureset__grid">
              ${FEATURES.map((f: Feature) => checkboxChip({ name: "features", value: f, checked: plan?.features.includes(f) ?? false, label: FEATURE_LABEL[f] }))}
            </div>
          </fieldset>
        </form>`,
        footer: html`<button class="btn btn--ghost" type="button" data-act="modal-close">Cancel</button>
          <button class="btn btn--signal" type="submit" form="plan-form">${isNew ? "Create plan" : "Save plan"}</button>`,
      });
    }

    /* -------------------------------------------------------------------- */
    case "trial": {
      const tenant = tenantOf(state, modal.tenantId);
      if (!tenant) return html``;
      const ends = tenant.trialEndsAt ?? new Date().toISOString();
      return modalShell({
        title: "Extend the trial",
        subtitle: `${tenant.name} currently ends ${shortDate(ends)} (${Math.max(daysUntil(ends) ?? 0, 0)} days left).`,
        size: "sm",
        body: html`<form data-form="trial" data-id="${tenant.id}" id="trial-form">
          ${selectField({
            label: "Add",
            name: "days",
            value: "7",
            options: [
              { value: "3", label: "3 days" },
              { value: "7", label: "7 days" },
              { value: "14", label: "14 days" },
              { value: "30", label: "30 days" },
            ],
          })}
          <p class="notice notice--info">${icon("clock", 15)} New end date: <strong>${shortDate(addDays(ends, 7))}</strong> if you pick 7 days. Extension is logged with the old date.</p>
          <p class="fineprint">Extending is for onboarding, not for avoiding a decision. If they will not convert, note why.</p>
        </form>`,
        footer: html`<button class="btn btn--ghost" type="button" data-act="modal-close">Cancel</button>
          <button class="btn btn--signal" type="submit" form="trial-form">Extend trial</button>`,
      });
    }

    /* -------------------------------------------------------------------- */
    case "grace": {
      const tenant = tenantOf(state, modal.tenantId);
      if (!tenant) return html``;
      return modalShell({
        title: "Grant a grace period",
        subtitle: `${tenant.name} keeps trading, and the clock keeps running. Seven days is the usual ask.`,
        size: "md",
        body: html`<form class="formgrid" data-form="grace" data-id="${tenant.id}" id="grace-form">
          ${field({ label: "Days of grace", name: "days", type: "number", value: 7, min: 1, max: 30, required: true })}
          ${selectField({
            label: "Reason",
            name: "reasonPreset",
            value: "Cash-flow — payment promised",
            options: [
              { value: "Cash-flow — payment promised", label: "Cash-flow — payment promised" },
              { value: "Seasonal business — pays after harvest", label: "Seasonal business — pays after harvest" },
              { value: "Bank or MoMo outage on their side", label: "Bank or MoMo outage on their side" },
              { value: "Onboarding still finishing", label: "Onboarding still finishing" },
              { value: "Other — write it below", label: "Other — write it below" },
            ],
          })}
          ${textareaField({ label: "Note for the log", name: "reason", rows: 2, wide: true, placeholder: "What they told you, and when they promised to pay" })}
        </form>`,
        footer: html`<button class="btn btn--ghost" type="button" data-act="modal-close">Cancel</button>
          <button class="btn btn--signal" type="submit" form="grace-form">Grant grace</button>`,
      });
    }

    /* -------------------------------------------------------------------- */
    case "suspend": {
      const tenant = tenantOf(state, modal.tenantId);
      if (!tenant) return html``;
      const maint = maintenanceFor(tenant, data.platform);
      return modalShell({
        title: `Suspend ${tenant.name}?`,
        subtitle: "This changes access. The shop stops posting on its next sync — within five minutes.",
        size: "md",
        tone: "danger",
        body: html`<form data-form="suspend" data-id="${tenant.id}" id="suspend-form">
          <div class="accesspreview">
            <div><span>Now</span>${statusBadge(tenant.status)}</div>
            <div><span>After</span><span class="badge badge--danger"><span class="dot"></span>Suspended</span></div>
            <div><span>Writes</span><strong>blocked</strong></div>
            <div><span>Reads</span><strong>owner can still see history</strong></div>
            <div><span>Maintenance</span><strong>${maint.active ? maint.scope : "none"}</strong></div>
          </div>
          ${selectField({
            label: "Reason",
            name: "reasonPreset",
            value: "Non-payment — invoice overdue",
            options: [
              { value: "Non-payment — invoice overdue", label: "Non-payment — invoice overdue" },
              { value: "Customer asked us to freeze the account", label: "Customer asked us to freeze the account" },
              { value: "Chargeback or payment dispute", label: "Chargeback or payment dispute" },
              { value: "Terms breached — data misuse", label: "Terms breached — data misuse" },
              { value: "Other — write it below", label: "Other — write it below" },
            ],
          })}
          ${textareaField({ label: "What happened", name: "reason", rows: 3, wide: true, required: true, placeholder: "This sentence is read back to the owner and stored in the audit log." })}
          <p class="fineprint">Suspension keeps every record. Reactivating later restores access without losing a single sale.</p>
        </form>`,
        footer: html`<button class="btn btn--ghost" type="button" data-act="modal-close">Keep access</button>
          <button class="btn btn--danger" type="submit" form="suspend-form">Suspend access</button>`,
      });
    }

    /* -------------------------------------------------------------------- */
    case "cancel": {
      const tenant = tenantOf(state, modal.tenantId);
      if (!tenant) return html``;
      return modalShell({
        title: `Cancel ${tenant.name}'s subscription?`,
        subtitle: "The contract ends. The data stays for 90 days, then the retention policy applies.",
        size: "md",
        tone: "danger",
        body: html`<form data-form="cancel" data-id="${tenant.id}" id="cancel-form">
          ${textareaField({ label: "Why are they leaving", name: "reason", rows: 3, wide: true, required: true, placeholder: "Price, features, a competitor, or the shop closed — say which." })}
          <p class="notice notice--danger">${icon("alert", 15)} A cancellation is not reversible by the client. Reinstating means a new activation, and the gap stays in the log.</p>
        </form>`,
        footer: html`<button class="btn btn--ghost" type="button" data-act="modal-close">Keep the contract</button>
          <button class="btn btn--danger" type="submit" form="cancel-form">Cancel subscription</button>`,
      });
    }

    /* -------------------------------------------------------------------- */
    case "maintenance": {
      const tenant = tenantOf(state, modal.tenantId);
      if (!tenant) return html``;
      const existing = tenant.maintenance;
      const startsAt = existing?.startsAt ?? new Date().toISOString();
      return modalShell({
        title: existing?.enabled ? "Edit the maintenance window" : `Schedule a window for ${tenant.name}`,
        subtitle: "What the shop sees, when it starts, and what is allowed during it.",
        size: "lg",
        body: html`<form class="formgrid" data-form="maintenance" data-id="${tenant.id}" id="maintenance-form">
          ${field({ label: "Title", name: "title", value: existing?.title ?? "Scheduled maintenance", required: true, wide: true })}
          ${textareaField({ label: "Message the client reads", name: "message", value: existing?.message ?? "The shop is briefly closed while we finish an update. Your stock and sales are safe.", rows: 3, required: true, wide: true })}
          ${field({ label: "Starts", name: "startsAt", type: "datetime-local", value: localInput(startsAt), required: true })}
          ${field({ label: "Ends", name: "endsAt", type: "datetime-local", value: localInput(existing?.endsAt ?? addDays(startsAt, 1)), hint: "Leave blank for an open-ended window (dangerous: nobody is told when it ends)" })}
          ${selectField({
            label: "Scope",
            name: "scope",
            value: existing?.scope ?? "tenant",
            options: [
              { value: "tenant", label: maintenanceScopeLabel("tenant") },
              { value: "feature", label: maintenanceScopeLabel("feature") },
            ],
          })}
          <fieldset class="featureset">
            <legend>Features paused (only for feature scope)</legend>
            <div class="featureset__grid">
              ${FEATURES.map((f) => checkboxChip({ name: "features", value: f, checked: existing?.features.includes(f) ?? false, label: FEATURE_LABEL[f] }))}
            </div>
          </fieldset>
          ${switchRow({ name: "readOnly", checked: existing?.readOnly ?? true, title: "Read-only, not closed", hint: "Writes are refused, but stock, ledgers and receipts stay visible." })}
          ${switchRow({ name: "allowAdminPreview", checked: existing?.allowAdminPreview ?? true, title: "Let the owner keep a read-only view", hint: "The owner can see their own data while customers are blocked." })}
          <p class="notice notice--warn">${icon("alert", 15)} Every shop on this window sees the message above. Write it for the person standing at the counter, not for a changelog.</p>
        </form>`,
        footer: html`<button class="btn btn--ghost" type="button" data-act="modal-close">Cancel</button>
          <button class="btn btn--signal" type="submit" form="maintenance-form">${existing?.enabled ? "Save window" : "Open window"}</button>`,
      });
    }

    /* -------------------------------------------------------------------- */
    case "platform-maintenance": {
      const p = data.platform;
      return modalShell({
        title: "Platform-wide maintenance",
        subtitle: "Every client without its own window is affected. This is the switch people call about.",
        size: "lg",
        tone: "danger",
        body: html`<form class="formgrid" data-form="platform-maintenance" id="platform-form">
          ${field({ label: "Title", name: "title", value: p.title, required: true, wide: true })}
          ${textareaField({ label: "Message every shop reads", name: "message", value: p.message, rows: 3, required: true, wide: true })}
          ${field({ label: "Starts", name: "startsAt", type: "datetime-local", value: localInput(p.startsAt) })}
          ${field({ label: "Ends", name: "endsAt", type: "datetime-local", value: localInput(p.endsAt) })}
          ${switchRow({ name: "active", checked: p.active, title: "Activate on the platform", hint: "Off saves the wording without switching anything." })}
          ${switchRow({ name: "readOnly", checked: p.readOnly, title: "Read-only rather than blocked", hint: "Shops can look; nobody can post." })}
          ${switchRow({ name: "allowAdminPreview", checked: p.allowAdminPreview, title: "Owners keep a read-only preview", hint: "Recommended for planned upgrades." })}
          <p class="notice notice--danger">${icon("alert", 15)} ${data.tenants.length} clients receive this on their next poll. Clients with their own window keep the stricter of the two.</p>
        </form>`,
        footer: html`<button class="btn btn--ghost" type="button" data-act="modal-close">Cancel</button>
          <button class="btn btn--signal" type="submit" form="platform-form">Save platform window</button>`,
      });
    }

    /* -------------------------------------------------------------------- */
    case "confirm": {
      return modalShell({
        title: modal.title,
        subtitle: modal.body,
        size: "sm",
        tone: modal.tone === "danger" ? "danger" : "default",
        body: html`<p class="muted">This is recorded in the audit log with your name, the time, and the state before and after.</p>`,
        footer: html`<button class="btn btn--ghost" type="button" data-act="modal-close">Back out</button>
          <button class="btn btn--${modal.tone === "danger" ? "danger" : "signal"}" type="button" data-act="confirm-run">${modal.confirmLabel}</button>`,
      });
    }

    /* -------------------------------------------------------------------- */
    case "audit-detail": {
      const entry = data.audit.find((e) => e.id === modal.entryId);
      if (!entry) return html``;
      return modalShell({
        title: ACTION_LABEL[entry.action],
        subtitle: `${dateTime(entry.at)} · ${entry.operatorName} (${entry.operatorRole})`,
        size: "md",
        body: html`<div class="auditdetail">
          <p class="auditdetail__summary">${entry.summary}</p>
          <dl class="dgrid">
            <div><dt>Entry id</dt><dd class="mono">${entry.id}</dd></div>
            <div><dt>Scope</dt><dd>${entry.scope}</dd></div>
            <div><dt>Entity</dt><dd class="mono">${entry.entity}</dd></div>
            <div><dt>Client</dt><dd>${entry.tenantName ?? "— platform —"}</dd></div>
            <div><dt>Operator id</dt><dd class="mono">${entry.operatorId}</dd></div>
            <div><dt>Immutable</dt><dd>no edit path exists</dd></div>
          </dl>
          <div class="diffgrid">
            <div>
              <h4>Before</h4>
              ${entry.before ? html`<pre class="json">${JSON.stringify(entry.before, null, 2)}</pre>` : html`<p class="muted">Nothing existed before this action.</p>`}
            </div>
            <div>
              <h4>After</h4>
              ${entry.after ? html`<pre class="json">${JSON.stringify(entry.after, null, 2)}</pre>` : html`<p class="muted">Nothing was set by this action.</p>`}
            </div>
          </div>
          ${entry.tenantId ? html`<button class="btn btn--ghost btn--sm" type="button" data-act="tenant-open" data-id="${entry.tenantId}">Open the client</button>` : ""}
        </div>`,
        footer: html`<button class="btn btn--ghost" type="button" data-act="modal-close">Close</button>`,
      });
    }

    /* -------------------------------------------------------------------- */
    case "reset-demo": {
      return modalShell({
        title: "Reset the demo registry?",
        subtitle: "This restores the seeded clients, plans and history in this browser.",
        size: "sm",
        tone: "danger",
        body: html`<p class="muted">Only the local demo store can be reset. A deployment connected to an API has no such button, because a production log is not resettable.</p>`,
        footer: html`<button class="btn btn--ghost" type="button" data-act="modal-close">Keep my changes</button>
          <button class="btn btn--danger" type="button" data-act="reset-demo">Reset demo</button>`,
      });
    }
  }
}
