/**
 * One store, no framework.
 *
 * Screens never mutate state; they call `store.dispatch(...)` or `store.ui(...)`
 * and re-render from the snapshot. That is the whole pattern, and it keeps the
 * Hub's behaviour testable without a DOM.
 */
import type { Session } from "../types";
import type { AuditFilter, TenantFilter } from "../core/hub";
import { HubError, type Applied, type HubCommand, type HubData } from "../core/commands";
import type { HubAdapter, SignInResult, Snapshot } from "../data/adapter";

export type Screen = "overview" | "tenants" | "billing" | "maintenance" | "contract" | "audit" | "settings";

export type BillingTab = "attention" | "active" | "trial" | "grace_period" | "suspended" | "expired" | "cancelled";

export type Toast = { id: number; kind: "ok" | "error" | "info"; text: string };

export type Modal =
  | { kind: "none" }
  | { kind: "add-tenant" }
  | { kind: "edit-tenant"; tenantId: string }
  | { kind: "change-plan"; tenantId: string }
  | { kind: "edit-plan"; planId: string }
  | { kind: "new-plan" }
  | { kind: "trial"; tenantId: string }
  | { kind: "grace"; tenantId: string }
  | { kind: "suspend"; tenantId: string }
  | { kind: "cancel"; tenantId: string }
  | { kind: "maintenance"; tenantId: string }
  | { kind: "platform-maintenance" }
  | { kind: "confirm"; title: string; body: string; confirmLabel: string; tone: "danger" | "warn"; command: HubCommand }
  | { kind: "audit-detail"; entryId: string }
  | { kind: "reset-demo" };

export type UiState = {
  screen: Screen;
  tenantId: string | null;
  modal: Modal;
  toast: Toast | null;
  busy: boolean;
  filter: TenantFilter;
  auditFilter: AuditFilter;
  billingTab: BillingTab;
  contractTenantId: string | null;
  navOpen: boolean;
};

export type HubState = {
  status: "booting" | "signed_out" | "ready" | "error";
  error: string | null;
  session: Session | null;
  data: HubData | null;
  ui: UiState;
};

const initialUi = (): UiState => ({
  screen: "overview",
  tenantId: null,
  modal: { kind: "none" },
  toast: null,
  busy: false,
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
  auditFilter: { q: "", action: "all", tenantId: "all", operatorId: "all" },
  billingTab: "attention",
  contractTenantId: null,
  navOpen: false,
});

export class HubStore {
  private state: HubState = {
    status: "booting",
    error: null,
    session: null,
    data: null,
    ui: initialUi(),
  };

  private listeners = new Set<(s: HubState) => void>();
  private toastTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly adapter: HubAdapter) {}

  getState(): HubState {
    return this.state;
  }

  subscribe(listener: (s: HubState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private set(patch: Partial<HubState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener(this.state);
  }

  private setUi(patch: Partial<UiState>): void {
    this.set({ ui: { ...this.state.ui, ...patch } });
  }

  /* ---------------------------------------------------------------- boot -- */

  async init(): Promise<void> {
    try {
      const snapshot = await this.adapter.load();
      this.apply(snapshot);
      this.set({ status: snapshot.session ? "ready" : "signed_out", error: null });
      if (this.adapter.storageBlocked) {
        // Say it once, plainly. A demo that silently forgets is worse than one
        // that admits it is holding everything in memory.
        this.notify("info", "This browser is blocking local storage, so changes live in this tab only.");
      }
    } catch (error) {
      this.set({
        status: "error",
        error: error instanceof Error ? error.message : "The Hub could not load its data.",
      });
    }
  }

  private apply(snapshot: Snapshot | SignInResult): void {
    this.set({
      data: snapshot.data,
      session: snapshot.session,
      ui: {
        ...this.state.ui,
        contractTenantId: this.state.ui.contractTenantId ?? snapshot.data.tenants[0]?.id ?? null,
      },
    });
  }

  /* ---------------------------------------------------------------- auth -- */

  async signIn(pin: string): Promise<boolean> {
    this.setUi({ busy: true });
    try {
      const result = await this.adapter.signIn(pin);
      this.apply(result);
      this.set({ status: "ready", error: null });
      this.setUi({ busy: false, screen: "overview", modal: { kind: "none" } });
      this.notify("ok", `Signed in as ${result.session.name}.`);
      return true;
    } catch (error) {
      this.setUi({ busy: false });
      this.notify("error", error instanceof Error ? error.message : "Sign-in failed.");
      return false;
    }
  }

  async signOut(): Promise<void> {
    await this.adapter.signOut();
    const snapshot = await this.adapter.load();
    this.set({
      status: "signed_out",
      session: null,
      data: snapshot.data,
      ui: { ...initialUi(), toast: this.state.ui.toast },
    });
  }

  /* ------------------------------------------------------------ commands -- */

  async dispatch(command: HubCommand): Promise<boolean> {
    if (this.state.ui.busy) return false;
    this.setUi({ busy: true });
    try {
      const applied: Applied & { data: HubData } = await this.adapter.run(command);
      this.set({ data: applied.data, ui: { ...this.state.ui, busy: false, modal: { kind: "none" } } });
      this.notify("ok", applied.message);
      return true;
    } catch (error) {
      const message =
        error instanceof HubError || error instanceof Error
          ? error.message
          : "That change did not go through.";
      this.setUi({ busy: false });
      this.notify("error", message);
      return false;
    }
  }

  async resetDemo(): Promise<void> {
    if (!this.adapter.reset) return;
    this.setUi({ busy: true });
    const snapshot = await this.adapter.reset();
    this.apply(snapshot);
    this.setUi({ busy: false, modal: { kind: "none" } });
    this.notify("info", "Demo registry restored to its seeded state.");
  }

  /* ------------------------------------------------------------------ ui -- */

  ui(patch: Partial<UiState>): void {
    this.setUi(patch);
  }

  openTenant(tenantId: string): void {
    this.setUi({ tenantId, modal: { kind: "none" } });
  }

  closeTenant(): void {
    this.setUi({ tenantId: null });
  }

  modal(modal: Modal): void {
    this.setUi({ modal });
  }

  closeModal(): void {
    this.setUi({ modal: { kind: "none" } });
  }

  go(screen: Screen): void {
    this.setUi({ screen, tenantId: screen === "tenants" ? this.state.ui.tenantId : null, navOpen: false });
  }

  notify(kind: Toast["kind"], text: string): void {
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.setUi({ toast: { id: Date.now(), kind, text } });
    this.toastTimer = setTimeout(() => this.setUi({ toast: null }), kind === "error" ? 7_000 : 4_500);
  }

  /** Adapter identity, for the settings screen and the sign-in footer. */
  get adapterInfo(): { mode: HubAdapter["mode"]; label: string; canReset: boolean } {
    return { mode: this.adapter.mode, label: this.adapter.label, canReset: !!this.adapter.reset };
  }
}
