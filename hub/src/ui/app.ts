/**
 * Wiring: one delegated click handler, one form handler, one input handler.
 *
 * The Hub re-renders from a snapshot on every change. That sounds wasteful and
 * is, in the way a ledger is wasteful — fourteen rows of HTML cost less than the
 * bugs that come from a hand-maintained DOM. Typing is the only place it would
 * hurt, so the focused field is captured and restored around each render.
 */
import type { BusinessCategory, Feature } from "../types";
import {
  auditCsv,
  buildSyncPayload,
  can,
  planOf,
  shortDate,
  tenantsCsv,
  type HubCapability,
} from "../core/hub";
import { HubError, type NewTenantInput } from "../core/commands";
import type { HubState, Screen } from "../state/store";
import type { HubStore } from "../state/store";
import { copyText, downloadText, formChecked, formValue, formValues, html, qs, type Raw } from "./dom";
import { icon } from "./components";
import { renderShell, renderSignIn, renderErrorScreen, type SignInView } from "./shell";
import { renderOverview } from "./screens/overview";
import { renderTenants, renderInspector } from "./screens/tenants";
import { inTab, renderBilling } from "./screens/billing";
import { renderMaintenance } from "./screens/maintenance";
import { renderContract } from "./screens/contract";
import { renderAudit } from "./screens/audit";
import { renderSettings } from "./screens/settings";
import { renderModal } from "./modals";

export type MountOptions = {
  roster: { role: "founder" | "support" | "auditor"; name: string; pin: string }[];
};

type FocusSnapshot = { bind: string | null; form: string | null; name: string | null; start: number | null; end: number | null };

export function mount(root: HTMLElement, store: HubStore, options: MountOptions): void {
  let pin = "";
  let signInError: string | null = null;
  let lastRenderKey = "";
  let searchTimer: ReturnType<typeof setTimeout> | null = null;

  /* ------------------------------------------------------------ rendering */

  function render(): void {
    const state = store.getState();
    const focus = captureFocus();
    const scroll = window.scrollY;

    if (state.status === "booting") {
      root.innerHTML = `<div class="boot"><div class="boot__mark">${icon("overview", 28)}</div><p>Opening the Hub…</p></div>`;
      return;
    }

    if (state.status === "error") {
      root.innerHTML = renderErrorScreen(state).value;
      return;
    }

    if (state.status === "signed_out" || !state.session) {
      const view: SignInView = {
        pin,
        error: signInError,
        busy: state.ui.busy,
        adapterLabel: store.adapterInfo.label,
        mode: store.adapterInfo.mode,
        roster: options.roster,
      };
      root.innerHTML = renderSignIn(view).value;
      return;
    }

    const body = screenFor(state);
    const inspector = state.ui.tenantId ? renderInspector(state) : html``;
    const modal = renderModal(state);
    const toast = state.ui.toast
      ? html`<div class="toast toast--${state.ui.toast.kind}" role="status">
          <span class="toast__icon">${icon(state.ui.toast.kind === "error" ? "alert" : state.ui.toast.kind === "ok" ? "check" : "pulse", 16)}</span>
          <p>${state.ui.toast.text}</p>
          <button class="iconbtn iconbtn--sm" type="button" data-act="toast-close" aria-label="Dismiss">${icon("close", 14)}</button>
        </div>`
      : html``;

    const key = state.ui.screen;
    if (key !== lastRenderKey) {
      lastRenderKey = key;
      window.scrollTo({ top: 0 });
    }

    root.innerHTML = renderShell(state, body, { drawer: inspector, modal, toast }).value;
    restoreFocus(focus, scroll);
  }

  function screenFor(state: HubState): Raw {
    switch (state.ui.screen) {
      case "overview":
        return renderOverview(state);
      case "tenants":
        return renderTenants(state);
      case "billing":
        return renderBilling(state);
      case "maintenance":
        return renderMaintenance(state);
      case "contract":
        return renderContract(state);
      case "audit":
        return renderAudit(state);
      case "settings":
        return renderSettings(state, store.adapterInfo);
      default:
        return renderOverview(state);
    }
  }

  function captureFocus(): FocusSnapshot {
    const active = document.activeElement as HTMLElement | null;
    if (!active || !root.contains(active)) return { bind: null, form: null, name: null, start: null, end: null };
    const bind = active.getAttribute("data-bind");
    const form = active.closest("form")?.getAttribute("data-form") ?? null;
    const name = active.getAttribute("name");
    const input = active as HTMLInputElement;
    return {
      bind,
      form,
      name,
      start: typeof input.selectionStart === "number" ? input.selectionStart : null,
      end: typeof input.selectionEnd === "number" ? input.selectionEnd : null,
    };
  }

  function restoreFocus(focus: FocusSnapshot, scrollY: number): void {
    window.scrollTo({ top: scrollY });
    let target: HTMLInputElement | HTMLTextAreaElement | null = null;
    if (focus.bind) {
      target = qs<HTMLInputElement>(`[data-bind="${focus.bind}"]`);
    } else if (focus.form && focus.name) {
      target = qs<HTMLInputElement>(`form[data-form="${focus.form}"] [name="${focus.name}"]`);
    }
    if (!target) return;
    target.focus({ preventScroll: true });
    if (focus.start !== null && typeof target.setSelectionRange === "function") {
      try {
        target.setSelectionRange(focus.start, focus.end ?? focus.start);
      } catch {
        /* number/date inputs do not expose a caret; ignore */
      }
    }
  }

  /* -------------------------------------------------------------- actions */

  const state = () => store.getState();

  function tenantById(id: string | undefined) {
    return state().data?.tenants.find((t) => t.id === id) ?? null;
  }

  function requireTenant(id: string | undefined) {
    const tenant = tenantById(id);
    if (!tenant) throw new HubError("That client is not in the registry any more.");
    return tenant;
  }

  function explain(capability: HubCapability, verb: string): void {
    const role = state().session?.role ?? "auditor";
    store.notify("error", `Your role (${role}) cannot ${verb} (${capability}). A founder has to do this one.`);
  }

  type Handler = (el: HTMLElement) => void | Promise<void>;

  const clicks: Record<string, Handler> = {
    go: (el) => store.go((el.dataset.id ?? "overview") as Screen),
    reload: () => window.location.reload(),
    "toast-close": () => store.ui({ toast: null }),
    "toggle-nav": () => store.ui({ navOpen: !state().ui.navOpen }),

    "tenant-open": (el) => store.openTenant(el.dataset.id ?? ""),
    "tenant-close": () => store.closeTenant(),
    "modal-close": () => store.closeModal(),

    "modal-add-tenant": () => {
      if (!can(state().session?.role, "tenant.create")) return explain("tenant.create", "onboard a client");
      store.modal({ kind: "add-tenant" });
    },
    "modal-edit-tenant": (el) => store.modal({ kind: "edit-tenant", tenantId: el.dataset.id ?? "" }),
    "modal-change-plan": (el) => store.modal({ kind: "change-plan", tenantId: el.dataset.id ?? "" }),
    "modal-edit-plan": (el) => {
      if (!can(state().session?.role, "plan.update")) return explain("plan.update", "edit a plan");
      store.modal({ kind: "edit-plan", planId: el.dataset.id ?? "" });
    },
    "modal-new-plan": () => {
      if (!can(state().session?.role, "plan.update")) return explain("plan.update", "create a plan");
      store.modal({ kind: "new-plan" });
    },
    "modal-trial": (el) => store.modal({ kind: "trial", tenantId: el.dataset.id ?? "" }),
    "modal-grace": (el) => store.modal({ kind: "grace", tenantId: el.dataset.id ?? "" }),
    "modal-suspend": (el) => {
      if (!can(state().session?.role, "subscription.suspend")) return explain("subscription.suspend", "suspend access");
      store.modal({ kind: "suspend", tenantId: el.dataset.id ?? "" });
    },
    "modal-cancel": (el) => store.modal({ kind: "cancel", tenantId: el.dataset.id ?? "" }),
    "modal-maintenance": (el) => {
      if (!can(state().session?.role, "maintenance.toggle")) return explain("maintenance.toggle", "open a window");
      store.modal({ kind: "maintenance", tenantId: el.dataset.id ?? "" });
    },
    "modal-platform": () => {
      if (!can(state().session?.role, "maintenance.toggle")) return explain("maintenance.toggle", "switch the platform");
      store.modal({ kind: "platform-maintenance" });
    },
    "modal-reset-demo": () => store.modal({ kind: "reset-demo" }),

    "confirm-activate": (el) => {
      const tenant = tenantById(el.dataset.id);
      if (!tenant) return;
      const plan = state().data?.plans.find((p) => p.id === tenant.planId);
      store.modal({
        kind: "confirm",
        title: `Convert ${tenant.name} to a paid ${plan?.name ?? ""} contract?`,
        body: `Billing starts today and the next renewal is ${shortDate(new Date(Date.now() + 30 * 86_400_000).toISOString())}-ish, depending on the interval. The trial ends immediately.`,
        confirmLabel: "Activate subscription",
        tone: "warn",
        command: { type: "subscription.activate", tenantId: tenant.id, planId: tenant.planId, trial: false },
      });
    },
    "confirm-renew": (el) => {
      const tenant = requireTenant(el.dataset.id);
      store.modal({
        kind: "confirm",
        title: `Renew ${tenant.name} for another period?`,
        body: "This starts a fresh billing period from today and clears any grace or suspension. Payment is recorded outside the Hub.",
        confirmLabel: "Renew now",
        tone: "warn",
        command: { type: "subscription.activate", tenantId: tenant.id, planId: tenant.planId, trial: false },
      });
    },
    "confirm-reactivate": (el) => {
      const tenant = requireTenant(el.dataset.id);
      store.modal({
        kind: "confirm",
        title: `Reactivate ${tenant.name}?`,
        body: "The shop can trade again on its next sync, and a new billing period starts today. The suspension stays in the audit log.",
        confirmLabel: "Reactivate access",
        tone: "warn",
        command: { type: "subscription.reactivate", tenantId: tenant.id },
      });
    },
    "confirm-maintenance-off": (el) => {
      const tenant = requireTenant(el.dataset.id);
      store.modal({
        kind: "confirm",
        title: `End the window for ${tenant.name}?`,
        body: "The shop returns to normal immediately after its next sync — within five minutes.",
        confirmLabel: "End window",
        tone: "danger",
        command: { type: "maintenance.set", tenantId: tenant.id, maintenance: null },
      });
    },
    "confirm-platform-off": () => {
      store.modal({
        kind: "confirm",
        title: "Clear the platform-wide window?",
        body: "Every client without its own window returns to normal. Clients still inside their own window stay there.",
        confirmLabel: "Clear platform window",
        tone: "danger",
        command: { type: "maintenance.platform", patch: { active: false } },
      });
    },
    "confirm-run": async () => {
      const modal = state().ui.modal;
      if (modal.kind !== "confirm") return;
      await store.dispatch(modal.command);
    },

    "entitle-grant": async (el) => {
      const tenant = requireTenant(el.dataset.id);
      const feature = el.dataset.feature as Feature;
      await store.dispatch({
        type: "entitlements.set",
        tenantId: tenant.id,
        granted: [...tenant.entitlements.granted.filter((f) => f !== feature), feature],
        revoked: tenant.entitlements.revoked.filter((f) => f !== feature),
      });
    },
    "entitle-revoke": (el) => {
      const tenant = requireTenant(el.dataset.id);
      const feature = el.dataset.feature as Feature;
      store.modal({
        kind: "confirm",
        title: `Revoke ${feature.replace(/_/g, " ")} from ${tenant.name}?`,
        body: "The screen disappears from their app on the next sync. Their data stays on the device and returns if you grant it again.",
        confirmLabel: "Revoke feature",
        tone: "danger",
        command: {
          type: "entitlements.set",
          tenantId: tenant.id,
          granted: tenant.entitlements.granted.filter((f) => f !== feature),
          revoked: [...tenant.entitlements.revoked.filter((f) => f !== feature), feature],
        },
      });
    },
    "entitle-unset": async (el) => {
      const tenant = requireTenant(el.dataset.id);
      const feature = el.dataset.feature as Feature;
      await store.dispatch({
        type: "entitlements.set",
        tenantId: tenant.id,
        granted: tenant.entitlements.granted.filter((f) => f !== feature),
        revoked: tenant.entitlements.revoked.filter((f) => f !== feature),
      });
    },

    "contract-test": async (el) => {
      if (!can(state().session?.role, "contract.test")) return explain("contract.test", "validate a payload");
      await store.dispatch({ type: "contract.test", tenantId: el.dataset.id ?? "" });
    },
    "view-payload": (el) => {
      store.ui({ contractTenantId: el.dataset.id ?? null, tenantId: null });
      store.go("contract");
    },
    "contract-pick": (el) => store.ui({ contractTenantId: el.dataset.id ?? null, tenantId: null }),
    "tenant-audit": (el) => {
      store.ui({ auditFilter: { ...state().ui.auditFilter, tenantId: el.dataset.id ?? "all", q: "" }, tenantId: null });
      store.go("audit");
    },
    "audit-detail": (el) => store.modal({ kind: "audit-detail", entryId: el.dataset.id ?? "" }),
    "billing-tab": (el) => store.ui({ billingTab: (el.dataset.id ?? "attention") as never }),
    "focus-tenant-pick": () => {
      const select = qs<HTMLSelectElement>('form[data-form="pick-tenant-window"] select');
      select?.focus();
    },

    "role-explain": (el) => {
      const capability = (el.dataset.id ?? "tenant.update") as HubCapability;
      const role = state().session?.role ?? "auditor";
      store.notify("info", `A ${role} cannot do that (${capability}). Switch the demo to the founder account (PIN 2468) to try it.`);
    },

    "export-tenants": () => {
      const s = state();
      if (!s.data) return;
      const rows = s.data.tenants;
      downloadText(`hax-clients-${new Date().toISOString().slice(0, 10)}.csv`, tenantsCsv(rows, s.data.plans));
      store.notify("info", `Exported ${rows.length} clients to CSV.`);
    },
    "export-billing": () => {
      const s = state();
      if (!s.data) return;
      const tab = s.ui.billingTab;
      const rows = s.data.tenants.filter((t) => inTab(t, tab));
      downloadText(`hax-billing-${tab}-${new Date().toISOString().slice(0, 10)}.csv`, tenantsCsv(rows, s.data.plans));
      store.notify("info", `Exported ${rows.length} rows from the ${tab.replace(/_/g, " ")} view.`);
    },
    "export-audit": () => {
      const s = state();
      if (!s.data) return;
      const rows = s.data.audit.slice().sort((a, b) => b.at.localeCompare(a.at));
      downloadText(`hax-audit-${new Date().toISOString().slice(0, 10)}.csv`, auditCsv(rows));
      store.notify("info", `Exported ${rows.length} audit entries.`);
    },

    "clear-tenant-filters": () =>
      store.ui({
        filter: {
          q: "",
          status: "all",
          planId: "all",
          health: "all",
          district: "all",
          maintenance: "all",
          sync: "all",
          usage: "all",
        },
      }),
    "clear-audit-filters": () => store.ui({ auditFilter: { q: "", action: "all", tenantId: "all", operatorId: "all" } }),

    "copy-payload": async () => {
      const s = state();
      if (!s.data) return;
      const tenant = s.data.tenants.find((t) => t.id === s.ui.contractTenantId) ?? s.data.tenants[0];
      if (!tenant) return;
      const payload = buildSyncPayload(tenant, planOf(s.data.plans, tenant.planId), s.data.platform);
      const ok = await copyText(JSON.stringify(payload, null, 2));
      store.notify(ok ? "ok" : "error", ok ? "Payload copied to the clipboard." : "The browser refused the clipboard. Select the JSON and copy it by hand.");
    },

    "pin-key": (el) => {
      if (pin.length >= 6) return;
      pin += el.dataset.id ?? "";
      signInError = null;
      render();
    },
    "pin-clear": () => {
      pin = "";
      signInError = null;
      render();
    },
    "pin-fill": (el) => {
      pin = el.dataset.id ?? "";
      signInError = null;
      render();
      const form = qs<HTMLFormElement>('form[data-form="signin"]');
      form?.requestSubmit();
    },

    "sign-out": async () => {
      await store.signOut();
      pin = "";
      signInError = null;
    },
    "reset-demo": () => store.resetDemo(),
    "form-submit": () => {
      const active = document.activeElement?.closest("form") as HTMLFormElement | null;
      active?.requestSubmit();
    },
  };

  /* ---------------------------------------------------------------- forms */

  const forms: Record<string, (form: HTMLFormElement) => Promise<void> | void> = {
    signin: async (form) => {
      const entered = formValue(form, "pin") || pin;
      if (!entered) {
        signInError = "Enter a PIN to continue.";
        render();
        return;
      }
      const ok = await store.signIn(entered);
      if (ok) {
        pin = "";
        signInError = null;
      } else {
        signInError = state().ui.toast?.text ?? "That PIN is not recognised.";
        pin = "";
        render();
      }
    },

    "global-search": (form) => {
      const q = formValue(form, "q");
      store.ui({ filter: { ...state().ui.filter, q } });
      if (state().ui.screen !== "tenants") store.go("tenants");
    },

    "add-tenant": async (form) => {
      const input: NewTenantInput = {
        name: formValue(form, "name"),
        category: formValue(form, "category") as BusinessCategory,
        district: formValue(form, "district"),
        ownerName: formValue(form, "ownerName"),
        ownerPhone: formValue(form, "ownerPhone"),
        ownerEmail: formValue(form, "ownerEmail"),
        planId: formValue(form, "planId"),
        startTrial: formChecked(form, "startTrial"),
        seats: Number(formValue(form, "seats") || 1),
        branches: Number(formValue(form, "branches") || 1),
        notes: formValue(form, "notes"),
      };
      await store.dispatch({ type: "tenant.create", input });
    },

    "edit-tenant": async (form) => {
      const id = form.dataset.id ?? "";
      await store.dispatch({
        type: "tenant.update",
        tenantId: id,
        patch: {
          name: formValue(form, "name"),
          category: formValue(form, "category") as BusinessCategory,
          district: formValue(form, "district"),
          ownerName: formValue(form, "ownerName"),
          ownerPhone: formValue(form, "ownerPhone"),
          ownerEmail: formValue(form, "ownerEmail"),
          seats: Number(formValue(form, "seats") || 1),
          branches: Number(formValue(form, "branches") || 1),
          notes: formValue(form, "notes"),
        },
      });
    },

    "change-plan": async (form) => {
      const planId = formValue(form, "planId");
      const tenant = requireTenant(form.dataset.id);
      if (!planId) return;
      if (planId === tenant.planId) {
        store.notify("error", `${tenant.name} is already on that plan.`);
        return;
      }
      const plan = state().data?.plans.find((p) => p.id === planId);
      store.modal({
        kind: "confirm",
        title: `Move ${tenant.name} to ${plan?.name ?? "the new plan"}?`,
        body: plan
          ? `${plan.branchLimit} branches, ${plan.seatLimit} seats, ${plan.features.length} features at ${plan.priceUgx.toLocaleString("en-UG")} UGX per ${plan.interval === "yearly" ? "year" : "month"}. The change lands on their next sync.`
          : "The plan change lands on their next sync.",
        confirmLabel: "Move plan",
        tone: "warn",
        command: { type: "plan.change", tenantId: tenant.id, planId },
      });
    },

    "plan-save": async (form) => {
      const id = form.dataset.id ?? "";
      const features = formValues(form, "features") as Feature[];
      const base = {
        name: formValue(form, "name"),
        priceUgx: Number(formValue(form, "priceUgx") || 0),
        branchLimit: Number(formValue(form, "branchLimit") || 1),
        seatLimit: Number(formValue(form, "seatLimit") || 1),
        trialDays: Number(formValue(form, "trialDays") || 0),
        notes: formValue(form, "notes"),
        features,
      };
      if (id) {
        await store.dispatch({
          type: "plan.update",
          planId: id,
          patch: {
            ...base,
            tier: formValue(form, "tier") as "starter" | "growth" | "pro" | "custom",
            interval: formValue(form, "interval") as "monthly" | "yearly",
          },
        });
      } else {
        await store.dispatch({
          type: "plan.create",
          input: {
            ...base,
            tier: formValue(form, "tier") as "starter" | "growth" | "pro" | "custom",
            interval: formValue(form, "interval") as "monthly" | "yearly",
          },
        });
      }
    },

    trial: async (form) => {
      await store.dispatch({
        type: "subscription.extend_trial",
        tenantId: form.dataset.id ?? "",
        days: Number(formValue(form, "days") || 7),
      });
    },

    grace: async (form) => {
      const preset = formValue(form, "reasonPreset");
      const written = formValue(form, "reason").trim();
      const reason = written || preset;
      await store.dispatch({
        type: "subscription.grace",
        tenantId: form.dataset.id ?? "",
        days: Number(formValue(form, "days") || 7),
        reason,
      });
    },

    suspend: async (form) => {
      const preset = formValue(form, "reasonPreset");
      const written = formValue(form, "reason").trim();
      if (!written) {
        store.notify("error", "Write what happened. The reason is read back to the owner.");
        return;
      }
      await store.dispatch({
        type: "subscription.suspend",
        tenantId: form.dataset.id ?? "",
        reason: `${preset} — ${written}`,
      });
    },

    cancel: async (form) => {
      await store.dispatch({
        type: "subscription.cancel",
        tenantId: form.dataset.id ?? "",
        reason: formValue(form, "reason"),
      });
    },

    maintenance: async (form) => {
      const id = form.dataset.id ?? "";
      const tenant = requireTenant(id);
      const scope = (formValue(form, "scope") || "tenant") as "tenant" | "feature";
      const startsAt = new Date(formValue(form, "startsAt") || Date.now()).toISOString();
      const endsRaw = formValue(form, "endsAt");
      const maintenance = {
        enabled: true,
        title: formValue(form, "title"),
        message: formValue(form, "message"),
        startsAt,
        endsAt: endsRaw ? new Date(endsRaw).toISOString() : null,
        scope,
        features: scope === "feature" ? (formValues(form, "features") as Feature[]) : [],
        readOnly: formChecked(form, "readOnly"),
        allowAdminPreview: formChecked(form, "allowAdminPreview"),
        updatedBy: state().session?.name ?? "operator",
        updatedAt: new Date().toISOString(),
      };
      if (scope === "feature" && maintenance.features.length === 0) {
        store.notify("error", "Pick at least one feature to pause, or switch to whole-shop scope.");
        return;
      }
      void tenant;
      await store.dispatch({ type: "maintenance.set", tenantId: id, maintenance });
    },

    "platform-maintenance": async (form) => {
      await store.dispatch({
        type: "maintenance.platform",
        patch: {
          active: formChecked(form, "active"),
          title: formValue(form, "title"),
          message: formValue(form, "message"),
          startsAt: new Date(formValue(form, "startsAt") || Date.now()).toISOString(),
          endsAt: formValue(form, "endsAt") ? new Date(formValue(form, "endsAt")).toISOString() : null,
          readOnly: formChecked(form, "readOnly"),
          allowAdminPreview: formChecked(form, "allowAdminPreview"),
        },
      });
    },

    "tenant-notes": async (form) => {
      await store.dispatch({
        type: "tenant.update",
        tenantId: form.dataset.id ?? "",
        patch: { notes: formValue(form, "notes") },
      });
    },

    "contract-select": (form) => {
      store.ui({ contractTenantId: formValue(form, "tenantId") || null });
    },

    "pick-tenant-window": (form) => {
      const id = formValue(form, "tenantId");
      if (!id) return;
      if (!can(state().session?.role, "maintenance.toggle")) {
        store.notify("error", "Your role can view windows but not open them.");
        return;
      }
      store.modal({ kind: "maintenance", tenantId: id });
    },
  };

  /* --------------------------------------------------------------- events */

  root.addEventListener("click", (event) => {
    const target = event.target as HTMLElement;
    // The nearest handler wins: a quick action inside a clickable row runs the
    // action, not the row. Only the backdrop needs guarding, because the whole
    // dialog sits inside it.
    const trigger = target.closest<HTMLElement>("[data-act]");
    if (!trigger) return;
    if (trigger.classList.contains("modal-backdrop") && target.closest(".modal")) return;
    const handler = clicks[trigger.dataset.act ?? ""];
    if (!handler) return;
    event.preventDefault();
    void handler(trigger);
  });

  root.addEventListener("submit", (event) => {
    const form = event.target as HTMLFormElement;
    if (!(form instanceof HTMLFormElement)) return;
    const name = form.dataset.form ?? "";
    const handler = forms[name];
    if (!handler) return;
    event.preventDefault();
    void handler(form);
  });

  root.addEventListener("change", (event) => {
    const el = event.target as HTMLElement;
    if (!(el instanceof HTMLInputElement || el instanceof HTMLSelectElement)) return;
    if (el.closest("form[data-form]")) return;
    const name = el.getAttribute("name");
    if (!name) return;
    const screen = state().ui.screen;
    if (screen === "tenants") {
      const filter = { ...state().ui.filter };
      if (name === "status") filter.status = el.value as typeof filter.status;
      else if (name === "planId") filter.planId = el.value;
      else if (name === "health") filter.health = el.value as typeof filter.health;
      else if (name === "district") filter.district = el.value;
      else if (name === "maintenance") filter.maintenance = el.value as typeof filter.maintenance;
      else if (name === "sync") filter.sync = el.value as typeof filter.sync;
      else if (name === "usage") filter.usage = el.value as typeof filter.usage;
      store.ui({ filter });
    } else if (screen === "audit") {
      const filter = { ...state().ui.auditFilter };
      if (name === "action") filter.action = el.value as typeof filter.action;
      else if (name === "tenantId") filter.tenantId = el.value === "" ? "" : el.value;
      else if (name === "operatorId") filter.operatorId = el.value;
      store.ui({ auditFilter: filter });
    }
  });

  root.addEventListener("input", (event) => {
    const el = event.target as HTMLInputElement;
    if (!el.matches("input[data-bind]")) return;
    const bind = el.dataset.bind;
    const typed = el.value;
    if (searchTimer) clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      if (bind === "tenant-q") store.ui({ filter: { ...state().ui.filter, q: typed } });
      if (bind === "audit-q") store.ui({ auditFilter: { ...state().ui.auditFilter, q: typed } });
      if (bind === "audit-from") store.ui({ auditFilter: { ...state().ui.auditFilter, from: typed || undefined } });
      if (bind === "audit-to") store.ui({ auditFilter: { ...state().ui.auditFilter, to: typed || undefined } });
    }, 140);
  });

  root.addEventListener("keydown", (event) => {
    const key = (event as KeyboardEvent).key;
    if (key === "Escape") {
      const s = state();
      if (s.ui.modal.kind !== "none") store.closeModal();
      else if (s.ui.tenantId) store.closeTenant();
      return;
    }
    const target = event.target as HTMLElement;
    if (key === "Enter" && target.matches('tr[role="button"]')) {
      event.preventDefault();
      const act = target.dataset.act;
      const handler = act ? clicks[act] : undefined;
      if (handler) void handler(target);
    }
  });

  /* ----------------------------------------------------------------- boot */

  store.subscribe(() => render());
  render();
  void store.init();
}
