/**
 * The sync contract: the one document that both sides obey.
 *
 * The left column is what this client will receive on its next poll. The right
 * column is the contract itself and the release history, because the question
 * "why did the shop stop showing the tax screen" is usually answered by a version
 * that changed the payload, not by the shop.
 */
import {
  buildSyncPayload,
  can,
  dateTime,
  daysUntil,
  effectiveFeatures,
  maintenanceFor,
  planOf,
  relative,
  STATUS_LABEL,
  validateSyncPayload,
} from "../../core/hub";
import type { HubState } from "../../state/store";
import { html, type Raw } from "../dom";
import { emptyState, icon, jsonBlock, panel, statusBadge, tierBadge } from "../components";

const FIELD_DOCS: { path: string; meaning: string }[] = [
  { path: "schema", meaning: "Version of this contract. The spoke refuses anything it does not know." },
  { path: "issuedAt", meaning: "Server clock when the payload was made. Used to order polls." },
  { path: "tenant.*", meaning: "Identity: id, the account number read out on calls, trading name." },
  { path: "subscription.status", meaning: "One of active, trial, grace_period, suspended, expired, cancelled." },
  { path: "subscription.expiresAt", meaning: "Epoch ms after which the app must re-poll before trusting the rest." },
  { path: "entitlements.features", meaning: "The exact screens the shop may draw. Anything absent is hidden." },
  { path: "entitlements.branches / seats", meaning: "Hard limits enforced at the till, not only in the Hub." },
  { path: "entitlements.planVersion", meaning: "Bumped whenever a plan changes, so the app can refresh its copy." },
  { path: "maintenance.*", meaning: "A notice to draw, plus whether reads are allowed and writes are blocked." },
  { path: "digest", meaning: "Short hash of the feature list; the app logs it to spot a dropped sync." },
];

export function renderContract(state: HubState): Raw {
  const data = state.data;
  if (!data) return emptyState({ title: "No data", body: "Nothing to build a payload from." });
  const tenantId = state.ui.contractTenantId ?? data.tenants[0]?.id;
  const tenant = data.tenants.find((t) => t.id === tenantId) ?? data.tenants[0];
  if (!tenant) return emptyState({ title: "No clients", body: "Add a client before testing the contract." });

  const plan = planOf(data.plans, tenant.planId);
  const payload = buildSyncPayload(tenant, plan, data.platform);
  const issues = validateSyncPayload(payload);
  const canTest = can(state.session?.role, "contract.test");
  const features = effectiveFeatures(tenant, plan);
  const maint = maintenanceFor(tenant, data.platform);
  const lastTest = data.audit
    .filter((e) => e.action === "contract.test" && e.tenantId === tenant.id)
    .sort((a, b) => b.at.localeCompare(a.at))[0];

  const fleet = data.tenants.map((t) => {
    const p = buildSyncPayload(t, planOf(data.plans, t.planId), data.platform);
    return { tenant: t, payload: p, issues: validateSyncPayload(p) };
  });
  const fleetBad = fleet.filter((f) => f.issues.length > 0);

  return html`<div class="stack">
  <header class="pagehead">
    <div>
      <p class="eyebrow">${icon("contract", 14)} Contract · hax.hub/v1</p>
      <h1>Sync contract</h1>
      <p class="lede">What the Hub tells each shop, and what the shop is allowed to believe. One payload, derived — never typed.</p>
    </div>
    <div class="pagehead__actions">
      <form class="inlineform" data-form="contract-select">
        <select class="input select" name="tenantId" aria-label="Client">
          ${data.tenants.map((t) => html`<option value="${t.id}" ${t.id === tenant.id ? "selected" : ""}>${t.name} · ${t.accountNo}</option>`)}
        </select>
        <button class="btn btn--ghost" type="submit">${icon("search", 15)} Inspect</button>
      </form>
      <button class="btn btn--ghost" type="button" data-act="copy-payload">${icon("copy", 16)} Copy JSON</button>
      <button class="btn btn--signal" type="button" data-act="contract-test" data-id="${tenant.id}" ${canTest ? "" : html`disabled`}>
        ${icon("pulse", 16)} Validate &amp; log
      </button>
    </div>
  </header>

  <div class="contracthead">
    <div class="contracthead__client">
      <span class="avatar">${tenant.name.slice(0, 2).toUpperCase()}</span>
      <div>
        <strong>${tenant.name}</strong>
        <small class="mono">${tenant.accountNo} · ${plan?.name ?? "no plan"} · v${plan?.version ?? 0}</small>
      </div>
    </div>
    ${statusBadge(tenant.status)}
    ${tierBadge(plan)}
    <span class="tag tag--muted">${features.length} features</span>
    <span class="tag tag--${maint.active ? "danger" : "muted"}">maintenance: ${maint.active ? maint.scope : "none"}</span>
    <span class="tag tag--muted mono">digest ${payload.digest}</span>
    <span class="contracthead__spacer"></span>
    <span class="fineprint">Issued ${dateTime(payload.issuedAt)} · expires in ${Math.max(0, Math.round((payload.subscription.expiresAt - Date.now()) / 1000))}s</span>
  </div>

  <div class="grid grid--3-2">
    ${panel({
      title: "Payload preview",
      subtitle: "Exactly the body the spoke receives — no extra fields, nothing personalised on the client",
      actions: html`<button class="btn btn--ghost btn--sm" type="button" data-act="copy-payload">${icon("copy", 14)} Copy</button>`,
      body: html`<div class="jsonwrap">
        ${jsonBlock(payload)}
      </div>
      <div class="contractmeta">
        <div><span>Features</span><strong>${features.join(", ")}</strong></div>
        <div><span>Next renewal</span><strong>${payload.subscription.renewalAt ? dateTime(payload.subscription.renewalAt) : "—"}</strong></div>
        <div><span>Read allowed</span><strong>${payload.maintenance.readOnly || !payload.maintenance.active ? "yes" : "no"}</strong></div>
        <div><span>Last validated</span><strong>${lastTest ? `${relative(lastTest.at)} by ${lastTest.operatorName}` : "never from the Hub"}</strong></div>
      </div>`,
    })}

    <div class="stack stack--tight">
      ${panel({
        title: "Validation",
        subtitle: issues.length ? "The payload would be rejected" : "Passes every rule in the contract",
        body: html`<div class="verdict verdict--${issues.length ? "bad" : "good"}">
          <span class="verdict__icon">${icon(issues.length ? "alert" : "check", 20)}</span>
          <div>
            <strong>${issues.length ? `${issues.length} problem${issues.length === 1 ? "" : "s"}` : "Valid against hax.hub/v1"}</strong>
            <small>${issues.length ? "Fix the client record, then validate again." : "Schema, account number, status, expiry, features and maintenance flags all check out."}</small>
          </div>
        </div>
        ${issues.length
          ? html`<ul class="issuelist">
              ${issues.map((issue) => html`<li><code class="mono">${issue.field}</code><span>${issue.message}</span></li>`)}
            </ul>`
          : ""}
        <p class="fineprint">Validation runs in the browser and again in the adapter. Testing writes an audit row — a claim of “looks fine” with no timestamp is not evidence.</p>`,
      })}

      ${panel({
        title: "Release notes",
        subtitle: "What changed on the spoke side of this contract",
        body: html`<ol class="releases">
          ${data.releases.map(
            (release) => html`<li>
              <div class="releases__head">
                <span class="tag tag--info mono">v${release.version}</span>
                <small>${relative(release.at)}</small>
              </div>
              <p class="releases__sum">${release.summary}</p>
              <ul>
                ${release.changes.map((change) => html`<li>${change}</li>`)}
              </ul>
            </li>`,
          )}
        </ol>`,
      })}
    </div>
  </div>

  ${panel({
    title: "Fleet check",
    subtitle: `${fleet.length - fleetBad.length} of ${fleet.length} clients produce a valid payload right now`,
    actions: html`<button class="btn btn--ghost btn--sm" type="button" data-act="go" data-id="audit">Audit history</button>`,
    body: html`<div class="tablewrap">
      <table class="table">
        <thead><tr><th>Client</th><th>Status</th><th>Plan</th><th>Features</th><th>Maintenance</th><th>Digest</th><th>Result</th></tr></thead>
        <tbody>
          ${fleet.map(({ tenant: t, payload: pl, issues: problems }) => {
            const maintState = maintenanceFor(t, data.platform);
            return html`<tr class="row" data-act="contract-pick" data-id="${t.id}" tabindex="0" role="button">
              <td><div class="cellname"><span class="avatar avatar--sm">${t.name.slice(0, 2).toUpperCase()}</span><span><strong>${t.name}</strong><small class="mono">${t.accountNo}</small></span></div></td>
              <td>${statusBadge(t.status)}<small class="block muted">${STATUS_LABEL[t.status]}</small></td>
              <td>${tierBadge(planOf(data.plans, t.planId))}</td>
              <td><span class="mono">${pl.entitlements.features.length}</span> <span class="muted">/ ${data.plans.reduce((max, x) => Math.max(max, x.features.length), 0)}</span></td>
              <td>${maintState.active ? html`<span class="badge badge--warn">${maintState.scope}</span>` : html`<span class="muted">—</span>`}</td>
              <td class="mono small">${pl.digest}</td>
              <td>${problems.length ? html`<span class="badge badge--danger">${problems.length} issue${problems.length === 1 ? "" : "s"}</span>` : html`<span class="badge badge--ok">Valid</span>`}</td>
            </tr>`;
          })}
        </tbody>
      </table>
    </div>`,
  })}

  <div class="grid grid--2">
    ${panel({
      title: "Field reference",
      subtitle: "Every key in the payload, and why the shop needs it",
      body: html`<dl class="fielddocs">
        ${FIELD_DOCS.map((doc) => html`<div><dt class="mono">${doc.path}</dt><dd>${doc.meaning}</dd></div>`)}
      </dl>`,
    })}

    ${panel({
      title: "Rules the spoke applies",
      subtitle: "After the payload arrives",
      body: html`<ol class="rules">
        <li><strong>Reject stale.</strong> If <code class="mono">expiresAt</code> has passed, nothing in the payload is trusted until a fresh poll.</li>
        <li><strong>Hide, do not delete.</strong> A feature that is absent disappears from navigation; its data stays on the device.</li>
        <li><strong>Refuse writes in a window.</strong> Sales, transfers and edits fail with the operator's message, not a stack trace.</li>
        <li><strong>Keep the till honest.</strong> A suspended or expired subscription stops posting but still shows the shop's own history.</li>
        <li><strong>Log the digest.</strong> A payload whose digest differs from the last one is recorded locally, so support can see what the phone believed.</li>
      </ol>
      <p class="fineprint">The Hub never sends a price, a customer name or a sale. It sends permission and a notice — nothing else leaves the shop.</p>`,
    })}
  </div>

  <p class="fineprint fineprint--pad">
    Schema version <code class="mono">hax.hub/v1</code> is additive: new optional fields may appear, existing ones are never
    repurposed. A breaking change becomes <code class="mono">hax.hub/v2</code> and both are served until every spoke has updated.
    <span class="muted">Tenant ${tenant.name} renews ${payload.subscription.renewalAt ? `${daysUntil(payload.subscription.renewalAt)} days from today` : "without a date"}.</span>
  </p>
</div>`;
}
