/**
 * Maintenance control: one platform switch and a per-client dial, both with a
 * preview of the screen the shop will actually draw.
 */
import {
  can,
  dateTime,
  daysUntil,
  maintenanceFor,
  maintenanceScopeLabel,
  planOf,
  relative,
  shortDate,
} from "../../core/hub";
import type { HubState } from "../../state/store";
import { html, Raw } from "../dom";
import { emptyState, icon, panel } from "../components";

function shopNotice(opts: {
  title: string;
  message: string;
  readOnly: boolean;
  endsAt: string | null;
  allowPreview: boolean;
}): Raw {
  return html`<div class="spokepreview" aria-label="What the client sees">
  <div class="spokepreview__bar"><span class="dot dot--warn"></span> Shop app · notice screen</div>
  <div class="spokepreview__body">
    <span class="spokepreview__icon">${icon("maintenance", 26)}</span>
    <h3>${opts.title}</h3>
    <p>${opts.message}</p>
    <div class="spokepreview__meta">
      <span class="badge badge--warn">${opts.readOnly ? "Read-only — data visible, changes paused" : "Closed — writes blocked"}</span>
      ${opts.endsAt ? html`<span class="badge badge--muted">Back ${dateTime(opts.endsAt)}</span>` : html`<span class="badge badge--muted">No end time announced</span>`}
      ${opts.allowPreview ? html`<span class="badge badge--info">Owner may still view</span>` : ""}
    </div>
  </div>
  <div class="spokepreview__foot">This is the same payload field the spoke reads (<code class="mono">maintenance</code>).</div>
</div>`;
}

export function renderMaintenance(state: HubState): Raw {
  const data = state.data;
  if (!data) return emptyState({ title: "No data", body: "The registry is empty." });
  const role = state.session?.role;
  const editable = can(role, "maintenance.toggle");
  const p = data.platform;
  const now = new Date();
  const platformActive = p.active && (!p.endsAt || new Date(p.endsAt) > now);
  const affected = data.tenants.filter((t) => maintenanceFor(t, data.platform, now).active);
  const windows = data.tenants
    .filter((t) => t.maintenance?.enabled)
    .sort((a, b) => (b.maintenance?.updatedAt ?? "").localeCompare(a.maintenance?.updatedAt ?? ""));

  return html`<div class="stack">
  <header class="pagehead">
    <div>
      <p class="eyebrow">${icon("maintenance", 14)} Hub controls</p>
      <h1>Maintenance</h1>
      <p class="lede">Two switches: the platform (every shop) and a window for one client. Both are enforced by the sync payload, not by a promise.</p>
    </div>
    <div class="pagehead__actions">
      <form class="inlineform" data-form="pick-tenant-window">
        <select class="input select" name="tenantId" aria-label="Client for the window">
          ${data.tenants.map((t) => html`<option value="${t.id}">${t.name}</option>`)}
        </select>
        <button class="btn btn--ghost" type="submit" ${editable ? "" : html`disabled`}>${icon("plus", 16)} Target a client</button>
      </form>
    </div>
  </header>

  <div class="grid grid--2-1">
    ${panel({
      title: "Platform-wide window",
      subtitle: "Applies to every tenant that does not have its own override",
      actions: editable
        ? html`<div class="btnrow btnrow--tight">
            ${platformActive
              ? html`<button class="btn btn--danger btn--sm" type="button" data-act="confirm-platform-off">End window</button>`
              : html`<button class="btn btn--signal btn--sm" type="button" data-act="modal-platform">Open a window</button>`}
            <button class="btn btn--ghost btn--sm" type="button" data-act="modal-platform">${p.active ? "Edit" : "Schedule"}</button>
          </div>`
        : html`<span class="badge badge--muted">${icon("lock", 12)} Read-only role</span>`,
      body: html`<div class="platformstate ${platformActive ? "is-on" : ""}">
        <div class="platformstate__badge">${platformActive ? html`<span class="beacon beacon--on">${icon("pulse", 15)} Live now</span>` : html`<span class="beacon">${icon("pulse", 15)} Not active</span>`}</div>
        <h3>${p.title}</h3>
        <p>${p.message}</p>
        <dl class="dgrid">
          <div><dt>Starts</dt><dd>${dateTime(p.startsAt)}</dd></div>
          <div><dt>Ends</dt><dd>${p.endsAt ? dateTime(p.endsAt) : "Open-ended"}</dd></div>
          <div><dt>Mode</dt><dd>${p.readOnly ? "Read-only" : "Writes blocked"}</dd></div>
          <div><dt>Admin preview</dt><dd>${p.allowAdminPreview ? "Allowed" : "Off"}</dd></div>
          <div><dt>Set by</dt><dd>${p.updatedBy}</dd></div>
          <div><dt>Updated</dt><dd>${relative(p.updatedAt)}</dd></div>
        </dl>
        <p class="fineprint">${affected.length} of ${data.tenants.length} clients are inside a maintenance window right now.</p>
      </div>`,
    })}

    ${panel({
      title: "What the client sees",
      subtitle: "Drawn from the same payload the spoke reads",
      body: shopNotice({
        title: p.title || "Maintenance",
        message: p.message || "We are making an update. Your data is safe.",
        readOnly: p.readOnly,
        endsAt: p.endsAt,
        allowPreview: p.allowAdminPreview,
      }),
    })}
  </div>

  <section class="panel panel--raised">
    <header class="panel__head">
      <div>
        <h2 class="panel__title">Targeted windows</h2>
        <p class="panel__sub">${windows.length} client${windows.length === 1 ? "" : "s"} with a window configured</p>
      </div>
      <div class="btnrow btnrow--tight">
        <button class="btn btn--ghost btn--sm" type="button" data-act="go" data-id="contract">See payload shape</button>
      </div>
    </header>
    <div class="panel__body">
      ${windows.length
        ? html`<div class="tablewrap">
            <table class="table">
              <thead>
                <tr><th>Client</th><th>Scope</th><th>Window</th><th>Mode</th><th>State</th><th></th></tr>
              </thead>
              <tbody>
                ${windows.map((tenant) => {
                  const m = tenant.maintenance!;
                  const active = maintenanceFor(tenant, data.platform, now);
                  const startsIn = daysUntil(m.startsAt, now) ?? 0;
                  return html`<tr class="row" data-act="tenant-open" data-id="${tenant.id}" tabindex="0" role="button">
                    <td>
                      <div class="cellname">
                        <span class="avatar avatar--sm">${tenant.name.slice(0, 2).toUpperCase()}</span>
                        <span><strong>${tenant.name}</strong><small class="mono">${tenant.accountNo} · ${planOf(data.plans, tenant.planId)?.name ?? "—"}</small></span>
                      </div>
                    </td>
                    <td>
                      <div class="cellstack">
                        <span>${maintenanceScopeLabel(m.scope)}</span>
                        ${m.scope === "feature" ? html`<small class="mono">${m.features.join(", ") || "no features picked"}</small>` : ""}
                      </div>
                    </td>
                    <td>
                      <div class="cellstack">
                        <span>${shortDate(m.startsAt)} → ${m.endsAt ? shortDate(m.endsAt) : "open"}</span>
                        <small>${startsIn > 0 ? `starts in ${startsIn}d` : m.endsAt ? `ends ${relative(m.endsAt)}` : "no end set"}</small>
                      </div>
                    </td>
                    <td>${m.readOnly ? html`<span class="badge badge--warn">Read-only</span>` : html`<span class="badge badge--danger">Blocked</span>`}
                      ${m.allowAdminPreview ? html`<small class="block muted">owner may preview</small>` : ""}</td>
                    <td>${active.active ? html`<span class="badge badge--danger"><span class="dot"></span>Live</span>` : html`<span class="badge badge--muted">Scheduled</span>`}</td>
                    <td class="cellactions" data-stop="1">
                      <button class="mini" type="button" data-act="modal-maintenance" data-id="${tenant.id}">Edit</button>
                      <button class="mini mini--danger" type="button" data-act="confirm-maintenance-off" data-id="${tenant.id}">End</button>
                    </td>
                  </tr>`;
                })}
              </tbody>
            </table>
          </div>`
        : emptyState({
            title: "No targeted windows",
            body: "Every client is open, subject only to the platform switch. Schedule a window when work on one shop's data needs the shop to pause.",
            compact: true,
            action: { label: "Pick a client above", act: "focus-tenant-pick" },
          })}
    </div>
  </section>

  <div class="grid grid--2">
    ${panel({
      title: "Schedule a window",
      subtitle: "The form is the confirmation: nothing is saved until you press the button",
      body: editable
        ? html`<p class="muted">Windows take a title, a message in plain words, an end time and two flags:</p>
            <ul class="deflist">
              <li><strong>Read-only</strong> — the shop can look at its data but cannot post a sale.</li>
              <li><strong>Admin preview</strong> — the owner keeps their own read-only view while customers are blocked.</li>
            </ul>
            <p class="muted">Every window is audited with who opened it, when it ends, and what the payload said.</p>
            <button class="btn btn--ghost btn--sm" type="button" data-act="focus-tenant-pick">${icon("arrow", 15)} Choose a client</button>`
        : html`<p class="muted">Your role can view windows but not open them.</p>`,
    })}
    ${panel({
      title: "House rules",
      subtitle: "How the platform behaves while a window is open",
      body: html`<ol class="rules">
        <li><strong>Platform beats client.</strong> A tenant window cannot override an active platform window.</li>
        <li><strong>Read-only still reads.</strong> Stock, ledgers and receipts stay visible; posting is refused at the till.</li>
        <li><strong>Payloads expire in five minutes.</strong> Closing a window reaches a shop within one poll, not one day.</li>
        <li><strong>No silent windows.</strong> A window with no title or message is rejected by the Hub.</li>
        <li><strong>Status is derived.</strong> "In maintenance" is computed from the window and the clock — never stored twice.</li>
      </ol>`,
    })}
  </div>
</div>`;
}
