/**
 * The Chrome: the rail, the top bar, the sign-in gate and the error screen.
 *
 * The Hub is its own product, and it looks like it: a dark control room with an
 * amber signal colour, monospaced account numbers and the word HUB on the door.
 * Nothing here shares a stylesheet, a component or a colour with the shop app.
 */
import type { OperatorRole } from "../types";
import { ROLE_LABEL } from "../core/hub";
import type { HubState, Screen } from "../state/store";
import { cls, html, initialsOf, Raw } from "./dom";
import { icon, raw } from "./components";

const NAV: { screen: Screen; label: string; short: string; icon: string }[] = [
  { screen: "overview", label: "Overview", short: "Home", icon: "overview" },
  { screen: "tenants", label: "Customers", short: "Clients", icon: "store" },
  { screen: "billing", label: "Billing", short: "Billing", icon: "billing" },
  { screen: "maintenance", label: "Maintenance", short: "Maint.", icon: "maintenance" },
  { screen: "contract", label: "Sync contract", short: "Sync", icon: "contract" },
  { screen: "audit", label: "Audit log", short: "Audit", icon: "audit" },
];

export function navCount(state: HubState, screen: Screen): number | null {
  const data = state.data;
  if (!data) return null;
  if (screen === "tenants") return data.tenants.length;
  if (screen === "billing")
    return data.tenants.filter((t) => ["grace_period", "suspended", "expired"].includes(t.status)).length;
  if (screen === "maintenance") {
    const tenantWindows = data.tenants.filter((t) => t.maintenance?.enabled).length;
    return data.platform.active ? tenantWindows + 1 : tenantWindows;
  }
  if (screen === "audit") return data.audit.length;
  return null;
}

export function brandMark(size = 34): Raw {
  return html`<span class="brandmark" style="--size:${size}px" aria-hidden="true">
  <svg viewBox="0 0 32 32" width="${size}" height="${size}">
    <rect x="1.5" y="1.5" width="29" height="29" rx="8.5" fill="none" stroke="currentColor" stroke-width="1.5" opacity=".45"/>
    <path d="M9 8.5v15M23 8.5v15M9 16h14" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/>
    <circle cx="23" cy="8.5" r="2.4" fill="var(--signal)"/>
  </svg>
</span>`;
}

/* -------------------------------------------------------------------------- */
/*  Sign in                                                                   */
/* -------------------------------------------------------------------------- */

export type SignInView = {
  pin: string;
  error: string | null;
  busy: boolean;
  adapterLabel: string;
  mode: "local" | "http";
  roster: { role: OperatorRole; name: string; pin: string }[];
};

export function renderSignIn(view: SignInView): Raw {
  const dots = (length: number) =>
    Array.from({ length }, (_, i) => html`<span class="${cls("pin-dot", i < view.pin.length && "pin-dot--on")}"></span>`);

  return html`<main class="gate">
  <section class="gate__brand">
    <div class="gate__brandtop">
      ${brandMark(40)}
      <div>
        <p class="gate__eyebrow">Hax · Platform Operations</p>
        <h1>Hub <span>Control Panel</span></h1>
      </div>
    </div>
    <p class="gate__lede">
      One desk for every client business on the platform: subscriptions, entitlements,
      maintenance windows and the sync contract their shops obey.
    </p>
    <ul class="gate__facts">
      <li>${icon("store")}<span><strong>Spoke registry</strong> — who is trading, on what plan, with which modules.</span></li>
      <li>${icon("billing")}<span><strong>Money</strong> — trials, renewals, grace, suspension, all dated and reasoned.</span></li>
      <li>${icon("maintenance")}<span><strong>Control</strong> — a platform-wide window or one shop, read-only or blocked.</span></li>
      <li>${icon("audit")}<span><strong>Accountability</strong> — every action lands in an append-only log.</span></li>
    </ul>
    <p class="gate__note">
      This is the operator console. Cashiers, stock clerks and shop owners sign in to the
      <em>shop app</em> — a separate product with a separate build.
    </p>
  </section>

  <section class="gate__card">
    <div class="gate__cardhead">
      <span class="lock">${icon("lock", 20)}</span>
      <div>
        <h2>Operator sign-in</h2>
        <p>Platform staff only. Sessions are logged.</p>
      </div>
    </div>

    <form class="gate__form" data-form="signin">
      <label class="field">
        <span class="field__label">Access PIN</span>
        <input class="pin-input" type="password" inputmode="numeric" pattern="[0-9]*" maxlength="6"
          name="pin" value="${view.pin}" autocomplete="off" aria-label="Access PIN" />
      </label>
      <div class="pin-dots" aria-hidden="true">${dots(Math.max(4, view.pin.length))}</div>

      <div class="keypad" role="group" aria-label="PIN keypad">
        ${["1", "2", "3", "4", "5", "6", "7", "8", "9"].map(
          (key) => html`<button type="button" class="keypad__key" data-act="pin-key" data-id="${key}">${key}</button>`,
        )}
        <button type="button" class="keypad__key keypad__key--soft" data-act="pin-clear" aria-label="Clear">C</button>
        <button type="button" class="keypad__key" data-act="pin-key" data-id="0">0</button>
        <button type="submit" class="keypad__key keypad__key--go" aria-label="Sign in">${icon("arrow", 20)}</button>
      </div>

      ${view.error ? html`<p class="gate__error" role="alert">${icon("alert", 16)} ${view.error}</p>` : ""}

      <button class="btn btn--signal btn--block" type="submit" ${view.busy ? raw("disabled") : ""}>
        ${view.busy ? "Checking…" : "Enter the Hub"}
      </button>
    </form>

    <div class="gate__demo">
      <p class="gate__demolabel">Demo operators — tap to fill</p>
      <div class="gate__roster">
        ${view.roster.map(
          (person) => html`<button class="rosterbtn" type="button" data-act="pin-fill" data-id="${person.pin}">
            <span class="rosterbtn__role">${ROLE_LABEL[person.role]}</span>
            <span class="rosterbtn__name">${person.name}</span>
            <span class="rosterbtn__pin">${person.pin}</span>
          </button>`,
        )}
      </div>
    </div>

    <p class="gate__adapter">${view.mode === "local" ? "Offline demo store" : "Connected"} · ${view.adapterLabel}</p>
  </section>
  </main>`;
}

/* -------------------------------------------------------------------------- */
/*  App shell                                                                 */
/* -------------------------------------------------------------------------- */

export function renderShell(state: HubState, body: Raw, extra: { toast: Raw; modal: Raw; drawer: Raw }): Raw {
  const session = state.session;
  const data = state.data;
  const screen = state.ui.screen;
  const platformOn = data?.platform.active ?? false;

  return html`<div class="app">
  <aside class="rail" aria-label="Sections">
    <a class="rail__brand" href="#" data-act="go" data-id="overview" aria-label="Hub overview">
      ${brandMark(36)}
      <span class="rail__brandtext"><strong>HUB</strong><small>control panel</small></span>
    </a>
    <nav class="rail__nav">
      ${NAV.map((item) => {
        const count = navCount(state, item.screen);
        const attention = item.screen === "billing" && (count ?? 0) > 0;
        return html`<button class="rail__item ${cls(screen === item.screen && "is-active")}" type="button"
          data-act="go" data-id="${item.screen}" ${screen === item.screen ? raw('aria-current="page"') : ""}>
          ${icon(item.icon, 20)}
          <span>${item.label}</span>
          ${count !== null && count > 0 ? html`<em class="${cls("rail__count", attention && "rail__count--warn")}">${count}</em>` : ""}
        </button>`;
      })}
    </nav>
    <div class="rail__foot">
      <button class="rail__item" type="button" data-act="go" data-id="settings">
        ${icon("settings", 20)} <span>Settings</span>
      </button>
      <div class="rail__operator">
        <span class="avatar avatar--${session?.role ?? "auditor"}">${initialsOf(session?.name ?? "?")}</span>
        <span class="rail__operatorname">
          <strong>${session?.name ?? "Signed out"}</strong>
          <small>${session ? ROLE_LABEL[session.role] : ""}</small>
        </span>
        <button class="iconbtn" type="button" data-act="sign-out" aria-label="Sign out" title="Sign out">${icon("logout", 18)}</button>
      </div>
    </div>
  </aside>

  <div class="stage">
    <header class="topbar">
      <div class="topbar__brand">
        ${brandMark(26)}
        <span><strong>Platform Hub</strong><small>Control panel</small></span>
      </div>
      <form class="topbar__search" data-form="global-search" role="search">
        ${icon("search", 16)}
        <input name="q" type="search" placeholder="Find a client, account number or owner…" value="${state.ui.filter.q ?? ""}" aria-label="Search clients" />
      </form>
      <div class="topbar__right">
        ${platformOn
          ? html`<span class="beacon beacon--on" title="${data?.platform.title ?? ""}">${icon("pulse", 15)} Platform window live</span>`
          : html`<span class="beacon">${icon("pulse", 15)} All systems nominal</span>`}
        <span class="rolepill rolepill--${session?.role ?? "auditor"}">${session ? ROLE_LABEL[session.role] : "—"}</span>
        <button class="topbar__me" type="button" data-act="go" data-id="settings" aria-label="Settings and session">
          <span class="avatar avatar--${session?.role ?? "auditor"}">${initialsOf(session?.name ?? "?")}</span>
        </button>
      </div>
    </header>

    <main class="screen" id="screen">${body}</main>

    <nav class="tabbar" aria-label="Sections">
      ${NAV.map((item) => {
        const count = navCount(state, item.screen);
        return html`<button class="tabbar__item ${cls(screen === item.screen && "is-active")}" type="button" data-act="go" data-id="${item.screen}">
          ${icon(item.icon, 21)}
          <span>${item.short}</span>
          ${item.screen === "billing" && (count ?? 0) > 0 ? html`<i class="tabbar__dot"></i>` : ""}
        </button>`;
      })}
    </nav>
  </div>

  ${extra.drawer} ${extra.modal} ${extra.toast}
</div>`;
}

export function renderErrorScreen(state: HubState): Raw {
  return html`<main class="gate gate--error">
  <section class="gate__card">
    ${brandMark(38)}
    <h2>The Hub could not start</h2>
    <p class="gate__error" role="alert">${state.error ?? "Unknown error"}</p>
    <p class="muted">If the Hub is pointed at an API, check that the server is reachable and that CORS allows this origin. Otherwise reload — the demo store may be blocked by private browsing.</p>
    <button class="btn btn--signal" type="button" data-act="reload">${icon("refresh", 16)} Reload</button>
  </section>
</main>`;
}
