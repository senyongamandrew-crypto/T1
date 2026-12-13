/**
 * Settings: who you are, what your role can do, where the data lives and how to
 * point the Hub at a real backend.
 */
import { can, ROLE_LABEL, type HubCapability } from "../../core/hub";
import type { OperatorRole } from "../../types";
import type { HubState } from "../../state/store";
import { html, Raw } from "../dom";
import { emptyState, icon, panel, raw } from "../components";

const CAPABILITY_ROWS: { capability: HubCapability; label: string }[] = [
  { capability: "tenant.view", label: "See clients and their records" },
  { capability: "tenant.create", label: "Onboard a new client" },
  { capability: "tenant.update", label: "Edit contact details and notes" },
  { capability: "plan.change", label: "Move a client between plans" },
  { capability: "plan.update", label: "Edit a plan's price and limits" },
  { capability: "subscription.activate", label: "Activate, renew, reactivate" },
  { capability: "subscription.extend", label: "Extend a trial or grant grace" },
  { capability: "subscription.suspend", label: "Suspend or cancel access" },
  { capability: "entitlement.change", label: "Grant or revoke a feature" },
  { capability: "maintenance.toggle", label: "Open maintenance windows" },
  { capability: "contract.test", label: "Validate and log a payload" },
  { capability: "audit.view", label: "Read the audit log" },
];

const ROLES: OperatorRole[] = ["founder", "support", "auditor"];

export function renderSettings(state: HubState, adapter: { mode: string; label: string; canReset: boolean }): Raw {
  const data = state.data;
  if (!data || !state.session) return emptyState({ title: "Signed out", body: "Sign in to see settings." });
  const session = state.session;
  const me = data.operators.find((o) => o.id === session.operatorId);

  return html`<div class="stack">
  <header class="pagehead">
    <div>
      <p class="eyebrow">${icon("settings", 14)} Hub settings</p>
      <h1>Settings</h1>
      <p class="lede">Your session, your role's reach, and where this deployment keeps its data.</p>
    </div>
    <div class="pagehead__actions">
      <button class="btn btn--ghost" type="button" data-act="sign-out">${icon("logout", 16)} Sign out</button>
    </div>
  </header>

  <div class="grid grid--2">
    ${panel({
      title: "Your session",
      subtitle: "Sessions are opened and closed in the audit log",
      body: html`<dl class="dgrid">
        <div><dt>Operator</dt><dd>${session.name}</dd></div>
        <div><dt>Email</dt><dd>${session.email}</dd></div>
        <div><dt>Role</dt><dd><span class="rolepill rolepill--${session.role}">${ROLE_LABEL[session.role]}</span></dd></div>
        <div><dt>Started</dt><dd>${new Date(session.startedAt).toLocaleString("en-GB")}</dd></div>
        <div><dt>Last seen</dt><dd>${me?.lastSeenAt ? new Date(me.lastSeenAt).toLocaleString("en-GB") : "now"}</dd></div>
        <div><dt>Session id</dt><dd class="mono">${session.operatorId}</dd></div>
      </dl>
      <p class="fineprint">The Hub does not share a session with the shop app. Different product, different cookie, different origin.</p>`,
    })}

    ${panel({
      title: "Data layer",
      subtitle: adapter.mode === "local" ? "Offline demo store" : "Connected to an API",
      body: html`<div class="adapterbox">
        <span class="badge badge--${adapter.mode === "local" ? "info" : "ok"}">${adapter.mode === "local" ? "localStorage" : "HTTP"}</span>
        <p>${adapter.label}</p>
      </div>
      <p class="muted small">
        ${adapter.mode === "local"
          ? "Changes persist in this browser only. Nothing is sent anywhere — which is also why two browsers show different data."
          : "Writes go to the configured backend. The adapter posts commands; the server applies them with the same rules and stores the audit rows."}
      </p>
      <pre class="json">window.HAX_HUB_API = {
  baseUrl: "https://hub-api.example.ug",
  auth: "cookie"
};</pre>
      <p class="fineprint">Drop that script tag before the bundle, or load the Hub with <code class="mono">?api=https://…</code> for a one-off. The README documents every endpoint.</p>
      ${adapter.canReset
        ? html`<div class="btnrow">
            <button class="btn btn--danger btn--sm" type="button" data-act="modal-reset-demo">${icon("refresh", 15)} Reset demo data</button>
          </div>`
        : ""}`,
    })}
  </div>

  ${panel({
    title: "Roles",
    subtitle: "The Hub's own table — the shop app's roles are a separate, unrelated set",
    body: html`<div class="tablewrap">
      <table class="table table--matrix">
        <thead>
          <tr><th>Capability</th>${ROLES.map((role) => html`<th>${ROLE_LABEL[role]}</th>`)}</tr>
        </thead>
        <tbody>
          ${CAPABILITY_ROWS.map(
            (row) => html`<tr>
              <td>${row.label}</td>
              ${ROLES.map(
                (role) => html`<td class="matrixcell">
                  ${can(role, row.capability)
                    ? html`<span class="tick">${icon("check", 15)}</span>`
                    : html`<span class="cross">${icon("close", 13)}</span>`}
                </td>`,
              )}
            </tr>`,
          )}
        </tbody>
      </table>
    </div>
    <p class="fineprint">Support can run the desk but cannot change a price or a contract's value. An auditor sees everything and can change nothing.</p>`,
  })}

  <div class="grid grid--2">
    ${panel({
      title: "Operators",
      subtitle: "Issued by the founder; PINs are never shown once set",
      body: html`<ul class="operatorlist">
        ${data.operators.map(
          (op) => html`<li>
            <span class="avatar avatar--${op.role}">${op.name.slice(0, 2).toUpperCase()}</span>
            <div>
              <strong>${op.name}</strong>
              <small>${op.email}</small>
            </div>
            <span class="rolepill rolepill--${op.role}">${ROLE_LABEL[op.role]}</span>
            <small class="muted">${op.lastSeenAt ? `seen ${new Date(op.lastSeenAt).toLocaleDateString("en-GB")}` : "never signed in"}</small>
          </li>`,
        )}
      </ul>
      <p class="fineprint">In a real deployment operators come from the server; the roster here is the adapter's, not a hard-coded list in the UI.</p>`,
    })}

    ${panel({
      title: "About this Hub",
      subtitle: "A separate product, a separate bundle",
      body: html`<p class="muted">
        The Hub Control Panel is the platform operator's console. It shares no types, components,
        styles or storage with the shop app — deliberately, so a cashier's screen can never grow a
        <em>suspend client</em> button.
      </p>
      <ul class="deflist">
        <li><strong>Contract</strong> — <code class="mono">hax.hub/v1</code>, served per tenant on their next poll.</li>
        <li><strong>Build</strong> — one IIFE bundle, no framework runtime, served as static files.</li>
        <li><strong>Data</strong> — swappable adapter: local demo store or REST backend.</li>
        <li><strong>Audit</strong> — written inside the same function that applies a change.</li>
      </ul>
      ${raw(
        '<p class="fineprint">Version 1.0.0 · built ' +
          new Date().toISOString().slice(0, 10) +
          " · © Hax Platform Operations</p>",
      )}`,
    })}
  </div>
</div>`;
}
