/**
 * The Hub's visual vocabulary: badges, panels, fields, the modal shell.
 *
 * Everything returns a `Raw` string so screens can nest the pieces inside `html`
 * without double-escaping. Nothing here knows about the store — a component
 * receives data and emits markup plus `data-act` hooks.
 */
import type { Feature, HealthStatus, Plan, SubscriptionStatus } from "../types";
import { STATUS_LABEL } from "../core/hub";
import { cls, html, Raw, raw } from "./dom";

export { raw };

/* -------------------------------------------------------------------------- */
/*  Icons                                                                     */
/* -------------------------------------------------------------------------- */

const ICONS: Record<string, string> = {
  overview: '<path d="M12 14a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z"/><path d="m13.4 10.6 3.1-3.1"/><path d="M20.5 15.5a9 9 0 1 0-17 0"/>',
  store:
    '<path d="M3 9.5 4.5 4h15L21 9.5"/><path d="M4 9.5V20h16V9.5"/><path d="M9 20v-6h6v6"/><path d="M3 9.5h18"/>',
  billing:
    '<rect x="2.5" y="5" width="19" height="14" rx="2.5"/><path d="M2.5 10h19"/><path d="M6 15h4"/>',
  maintenance:
    '<path d="M14.7 6.3a4 4 0 0 0 5 5l-9 9a2.8 2.8 0 0 1-4-4Z"/><path d="M17 3.5 20.5 7"/>',
  contract:
    '<path d="M13 2 4 14h7l-1 8 9-12h-7l1-8Z"/>',
  audit:
    '<path d="M5 3.5h11l3 3v14H5z"/><path d="M8.5 9h8"/><path d="M8.5 13h8"/><path d="M8.5 17h5"/>',
  settings:
    '<path d="M4 7h9"/><path d="M17 7h3"/><circle cx="15" cy="7" r="2"/><path d="M4 17h4"/><path d="M12 17h8"/><circle cx="10" cy="17" r="2"/>',
  logout: '<path d="M15 4h4v16h-4"/><path d="M10 8l-4 4 4 4"/><path d="M6 12h9"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/>',
  plus: '<path d="M12 5v14"/><path d="M5 12h14"/>',
  close: '<path d="m6 6 12 12"/><path d="m18 6-12 12"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  download: '<path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M4 19h16"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M15 6V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h1"/>',
  check: '<path d="m4 12.5 5 5L20 6.5"/>',
  alert: '<path d="m12 3 9.5 17H2.5L12 3Z"/><path d="M12 9v5"/><path d="M12 17h.01"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  lock: '<rect x="4.5" y="10.5" width="15" height="10" rx="2"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/>',
  refresh: '<path d="M3.5 12a8.5 8.5 0 0 1 14.6-5.9L21 9"/><path d="M21 4v5h-5"/><path d="M20.5 12a8.5 8.5 0 0 1-14.6 5.9L3 15"/><path d="M3 20v-5h5"/>',
  arrow: '<path d="M4 12h15"/><path d="m13 6 6 6-6 6"/>',
  building:
    '<path d="M4 20V5.5L12 3v17"/><path d="M12 9h7v11"/><path d="M2.5 20h19"/><path d="M7.5 8h1.5"/><path d="M7.5 12h1.5"/><path d="M7.5 16h1.5"/>',
  shield: '<path d="M12 3 20 6v6c0 4.5-3.4 7.6-8 9-4.6-1.4-8-4.5-8-9V6Z"/><path d="m8.5 12 2.5 2.5 4.5-5"/>',
  pulse: '<path d="M2.5 12h4l2.5-6 4 12 2.5-6h6"/>',
  key: '<circle cx="8" cy="8" r="4"/><path d="m11 11 9 9"/><path d="m15.5 15.5 2 2"/><path d="m18 13 2 2"/>',
  filter: '<path d="M3 5h18l-7 8v6l-4 2v-8Z"/>',
  menu: '<path d="M4 7h16"/><path d="M4 12h16"/><path d="M4 17h16"/>',
  external: '<path d="M14 4h6v6"/><path d="M20 4 11 13"/><path d="M18 14v5.5H4.5V6H10"/>',
};

export function icon(name: keyof typeof ICONS | string, size = 18): Raw {
  const body = ICONS[name] ?? ICONS.overview;
  return raw(
    `<svg class="ic" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`,
  );
}

/* -------------------------------------------------------------------------- */
/*  Badges                                                                    */
/* -------------------------------------------------------------------------- */

const STATUS_TONE: Record<SubscriptionStatus, string> = {
  active: "ok",
  trial: "info",
  grace_period: "warn",
  suspended: "danger",
  expired: "muted",
  cancelled: "muted",
};

export function statusBadge(status: SubscriptionStatus): Raw {
  return html`<span class="badge badge--${STATUS_TONE[status]}"><span class="dot"></span>${STATUS_LABEL[status]}</span>`;
}

export function healthBadge(health: HealthStatus, latencyMs?: number): Raw {
  const label = health === "healthy" ? "Healthy" : health === "degraded" ? "Degraded" : "Offline";
  const tone = health === "healthy" ? "ok" : health === "degraded" ? "warn" : "danger";
  return html`<span class="badge badge--${tone}">${label}${latencyMs !== undefined && latencyMs > 0 ? html` · ${latencyMs}ms` : ""}</span>`;
}

export function tierBadge(plan: Plan | null): Raw {
  const name = plan?.name ?? "No plan";
  return html`<span class="chip chip--tier chip--${plan?.tier ?? "custom"}">${name}</span>`;
}

export function featureChip(feature: Feature, mode: "plan" | "granted" | "revoked"): Raw {
  const suffix = mode === "granted" ? " +" : mode === "revoked" ? " −" : "";
  return html`<span class="chip chip--feature chip--${mode}">${FEATURE_LABEL[feature]}${suffix}</span>`;
}

export const FEATURE_LABEL: Record<Feature, string> = {
  pos: "Point of sale",
  inventory: "Stock",
  multi_unit: "Cartons & pieces",
  ledgers: "Credit ledgers",
  growth: "Growth reports",
  tax: "Tax & EFRIS basics",
  team: "Team & roles",
  audit: "Audit trail",
  multi_branch: "Multi-branch",
  efris: "EFRIS receipts",
  ussd: "USSD channel",
  api_access: "API access",
};

export const FEATURE_HINT: Record<Feature, string> = {
  pos: "Sell screen, receipts, cash and MoMo",
  inventory: "Items, stock counts, transfers",
  multi_unit: "Buy in cartons, sell in pieces",
  ledgers: "Customer credit and supplier balances",
  growth: "Daily summaries, best sellers, reorder hints",
  tax: "VAT lines and the tax report",
  team: "Staff accounts and role permissions",
  audit: "Who changed what, and when",
  multi_branch: "More than one shop on one account",
  efris: "URA fiscal receipts",
  ussd: "Orders and balances by feature phone",
  api_access: "Read/write API for their own tools",
};

/* -------------------------------------------------------------------------- */
/*  Layout pieces                                                             */
/* -------------------------------------------------------------------------- */

export function kpi(opts: {
  label: string;
  value: string;
  hint?: string;
  tone?: "neutral" | "ok" | "warn" | "danger" | "info";
  act?: string;
  id?: string;
}): Raw {
  return html`<button class="kpi kpi--${opts.tone ?? "neutral"}" ${opts.act ? html`data-act="${opts.act}"` : ""} ${opts.id ? html`data-id="${opts.id}"` : ""} type="button">
  <span class="kpi__label">${opts.label}</span>
  <span class="kpi__value">${opts.value}</span>
  <span class="kpi__hint">${opts.hint ?? ""}</span>
</button>`;
}

export function panel(opts: {
  title?: string;
  subtitle?: string;
  actions?: Raw;
  body: Raw;
  tone?: "flat" | "raised";
  id?: string;
}): Raw {
  return html`<section class="panel panel--${opts.tone ?? "raised"}" ${opts.id ? html`id="${opts.id}"` : ""}>
  ${opts.title
    ? html`<header class="panel__head">
        <div>
          <h2 class="panel__title">${opts.title}</h2>
          ${opts.subtitle ? html`<p class="panel__sub">${opts.subtitle}</p>` : ""}
        </div>
        ${opts.actions ?? ""}
      </header>`
    : ""}
  <div class="panel__body">${opts.body}</div>
</section>`;
}

export function emptyState(opts: {
  title: string;
  body: string;
  action?: { label: string; act: string; id?: string };
  compact?: boolean;
}): Raw {
  return html`<div class="empty ${opts.compact ? "empty--compact" : ""}">
  <div class="empty__mark">${icon("search", 22)}</div>
  <h3>${opts.title}</h3>
  <p>${opts.body}</p>
  ${opts.action
    ? html`<button class="btn btn--ghost" type="button" data-act="${opts.action.act}" ${opts.action.id ? html`data-id="${opts.action.id}"` : ""}>${opts.action.label}</button>`
    : ""}
</div>`;
}


/* -------------------------------------------------------------------------- */
/*  Forms                                                                     */
/* -------------------------------------------------------------------------- */

export function field(opts: {
  label: string;
  name: string;
  value?: string | number;
  type?: string;
  hint?: string;
  placeholder?: string;
  required?: boolean;
  disabled?: boolean;
  min?: number;
  max?: number;
  step?: number;
  wide?: boolean;
  mono?: boolean;
}): Raw {
  return html`<label class="field ${opts.wide ? "field--wide" : ""}">
  <span class="field__label">${opts.label}${opts.required ? html`<em>*</em>` : ""}</span>
  <input
    class="${cls("input", opts.mono && "input--mono")}"
    name="${opts.name}"
    type="${opts.type ?? "text"}"
    value="${opts.value ?? ""}"
    placeholder="${opts.placeholder ?? ""}"
    ${opts.required ? raw("required") : ""}
    ${opts.disabled ? raw("disabled") : ""}
    ${opts.min !== undefined ? html`min="${opts.min}"` : ""}
    ${opts.max !== undefined ? html`max="${opts.max}"` : ""}
    ${opts.step !== undefined ? html`step="${opts.step}"` : ""}
    autocomplete="off"
  />
  ${opts.hint ? html`<span class="field__hint">${opts.hint}</span>` : ""}
</label>`;
}

export function selectField(opts: {
  label: string;
  name: string;
  value: string;
  options: { value: string; label: string }[];
  hint?: string;
  disabled?: boolean;
  wide?: boolean;
}): Raw {
  return html`<label class="field ${opts.wide ? "field--wide" : ""}">
  <span class="field__label">${opts.label}</span>
  <select class="input select" name="${opts.name}" ${opts.disabled ? raw("disabled") : ""}>
    ${opts.options.map(
      (o) => html`<option value="${o.value}" ${o.value === opts.value ? raw("selected") : ""}>${o.label}</option>`,
    )}
  </select>
  ${opts.hint ? html`<span class="field__hint">${opts.hint}</span>` : ""}
</label>`;
}

export function textareaField(opts: {
  label: string;
  name: string;
  value?: string;
  hint?: string;
  rows?: number;
  placeholder?: string;
  wide?: boolean;
  required?: boolean;
}): Raw {
  return html`<label class="field ${opts.wide ? "field--wide" : ""}">
  <span class="field__label">${opts.label}${opts.required ? html`<em>*</em>` : ""}</span>
  <textarea class="input textarea" name="${opts.name}" rows="${opts.rows ?? 3}" placeholder="${opts.placeholder ?? ""}" ${opts.required ? raw("required") : ""}>${opts.value ?? ""}</textarea>
  ${opts.hint ? html`<span class="field__hint">${opts.hint}</span>` : ""}
</label>`;
}

export function switchRow(opts: {
  name: string;
  checked: boolean;
  title: string;
  hint?: string;
  tone?: "danger";
  disabled?: boolean;
}): Raw {
  return html`<label class="switchrow ${opts.tone === "danger" ? "switchrow--danger" : ""}">
  <span class="switchrow__text">
    <span class="switchrow__title">${opts.title}</span>
    ${opts.hint ? html`<span class="switchrow__hint">${opts.hint}</span>` : ""}
  </span>
  <input type="checkbox" name="${opts.name}" value="on" ${opts.checked ? raw("checked") : ""} ${opts.disabled ? raw("disabled") : ""} />
</label>`;
}

export function checkboxChip(opts: { name: string; value: string; checked: boolean; label: string }): Raw {
  return html`<label class="checkchip">
  <input type="checkbox" name="${opts.name}" value="${opts.value}" ${opts.checked ? raw("checked") : ""} />
  <span>${opts.label}</span>
</label>`;
}

/* -------------------------------------------------------------------------- */
/*  Overlays                                                                  */
/* -------------------------------------------------------------------------- */

export function modalShell(opts: {
  title: string;
  subtitle?: string;
  body: Raw;
  footer: Raw;
  size?: "sm" | "md" | "lg";
  tone?: "default" | "danger";
}): Raw {
  return html`<div class="modal-backdrop" data-act="modal-close">
  <div class="modal modal--${opts.size ?? "md"} modal--${opts.tone ?? "default"}" role="dialog" aria-modal="true" aria-label="${opts.title}" data-stop="1">
    <header class="modal__head">
      <div>
        <h2>${opts.title}</h2>
        ${opts.subtitle ? html`<p>${opts.subtitle}</p>` : ""}
      </div>
      <button class="iconbtn" type="button" data-act="modal-close" aria-label="Close">${icon("close")}</button>
    </header>
    <div class="modal__body">${opts.body}</div>
    <footer class="modal__foot">${opts.footer}</footer>
  </div>
</div>`;
}

export function jsonBlock(value: unknown): Raw {
  const text = JSON.stringify(value, null, 2);
  return html`<pre class="json">${text}</pre>`;
}
