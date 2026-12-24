/**
 * The audit log: append-only, searchable, and readable by someone who was not in
 * the room. There is no edit button and no delete button anywhere on this screen.
 */
import type { AuditAction } from "../../types";
import { ACTION_LABEL, dateTime, diffSummary, relative, searchAudit } from "../../core/hub";
import type { HubState } from "../../state/store";
import { html, Raw } from "../dom";
import { emptyState, icon, panel, selectField } from "../components";

const ACTIONS = Object.keys(ACTION_LABEL) as AuditAction[];

const TONE: Partial<Record<AuditAction, string>> = {
  "subscription.suspend": "danger",
  "subscription.cancel": "danger",
  "maintenance.toggle": "warn",
  "subscription.grace": "warn",
  "entitlement.revoke": "warn",
  "subscription.reactivate": "ok",
  "subscription.activate": "ok",
  "contract.test": "info",
  "operator.signin": "muted",
  "operator.signout": "muted",
};

export function renderAudit(state: HubState): Raw {
  const data = state.data;
  if (!data) return emptyState({ title: "No log", body: "The audit store is empty." });
  const filter = state.ui.auditFilter;
  const rows = searchAudit(data.audit, filter);
  const operators = [...new Map(data.audit.map((e) => [e.operatorId, e.operatorName])).entries()];
  const filtered = !!(filter.q || (filter.action && filter.action !== "all") || (filter.tenantId && filter.tenantId !== "all") || (filter.operatorId && filter.operatorId !== "all") || filter.from || filter.to);

  return html`<div class="stack">
  <header class="pagehead">
    <div>
      <p class="eyebrow">${icon("audit", 14)} Append-only</p>
      <h1>Audit log</h1>
      <p class="lede">Every access change, money decision and contract test, with the operator, the before and the after. Rows are never edited or deleted.</p>
    </div>
    <div class="pagehead__actions">
      <button class="btn btn--ghost" type="button" data-act="export-audit">${icon("download", 16)} Export CSV</button>
    </div>
  </header>

  <div class="auditnote">
    ${icon("shield", 16)}
    <p><strong>${data.audit.length}</strong> entries retained. This log is written by the same function that applies each change, so an action that happened without a row is not possible in this build. Corrections are new rows, not edits.</p>
  </div>

  <div class="toolbar">
    <label class="searchbox">
      ${icon("search", 16)}
      <input type="search" name="q" data-bind="audit-q" value="${filter.q ?? ""}" placeholder="Search summaries, clients, operators…" aria-label="Search audit" />
    </label>
    ${selectField({
      label: "Action",
      name: "action",
      value: filter.action ?? "all",
      options: [{ value: "all", label: "Any action" }, ...ACTIONS.map((a) => ({ value: a, label: ACTION_LABEL[a] }))],
    })}
    ${selectField({
      label: "Client",
      name: "tenantId",
      value: filter.tenantId ?? "all",
      options: [
        { value: "all", label: "Any client" },
        ...data.tenants.map((t) => ({ value: t.id, label: `${t.name} (${t.accountNo})` })),
        { value: "platform", label: "Platform only" },
      ],
    })}
    ${selectField({
      label: "Operator",
      name: "operatorId",
      value: filter.operatorId ?? "all",
      options: [{ value: "all", label: "Anyone" }, ...operators.map(([id, name]) => ({ value: id, label: name }))],
    })}
    <label class="field">
      <span class="field__label">From</span>
      <input class="input" type="date" name="from" data-bind="audit-from" value="${filter.from?.slice(0, 10) ?? ""}" />
    </label>
    <label class="field">
      <span class="field__label">To</span>
      <input class="input" type="date" name="to" data-bind="audit-to" value="${filter.to?.slice(0, 10) ?? ""}" />
    </label>
    ${filtered ? html`<button class="btn btn--ghost btn--sm toolbar__reset" type="button" data-act="clear-audit-filters">Clear</button>` : ""}
  </div>

  <p class="resultline"><strong>${rows.length}</strong> entries${filtered ? " matching the filters" : ""} · newest first</p>

  ${rows.length
    ? html`<div class="tablewrap">
        <table class="table table--audit">
          <thead>
            <tr><th>When</th><th>Operator</th><th>Action</th><th>Target</th><th>What changed</th><th></th></tr>
          </thead>
          <tbody>
            ${rows.map((entry) => {
              const diff = diffSummary(entry);
              return html`<tr class="row" data-act="audit-detail" data-id="${entry.id}" tabindex="0" role="button">
                <td>
                  <div class="cellstack">
                    <span>${dateTime(entry.at)}</span>
                    <small>${relative(entry.at)}</small>
                  </div>
                </td>
                <td>
                  <div class="cellstack">
                    <span>${entry.operatorName}</span>
                    <small>${entry.operatorRole}</small>
                  </div>
                </td>
                <td><span class="auditaction auditaction--${TONE[entry.action] ?? "muted"}">${ACTION_LABEL[entry.action]}</span></td>
                <td>
                  ${entry.tenantName
                    ? html`<button class="link" type="button" data-act="tenant-open" data-id="${entry.tenantId ?? ""}">${entry.tenantName}</button>
                        <small class="block mono">${entry.tenantId ?? ""}</small>`
                    : html`<span class="badge badge--muted">Platform</span>`}
                </td>
                <td>
                  <div class="cellstack">
                    <span>${entry.summary}</span>
                    ${diff ? html`<small class="mono diffline">${diff}</small>` : ""}
                  </div>
                </td>
                <td class="cellgo">${icon("arrow", 15)}</td>
              </tr>`;
            })}
          </tbody>
        </table>
      </div>`
    : emptyState({
        title: "No entries match",
        body: "Clear the filters, or widen the dates — the log goes back to the first tenant.",
        action: { label: "Clear filters", act: "clear-audit-filters" },
      })}

  ${panel({
    title: "What gets logged",
    subtitle: "The complete list, so nothing about the log is a surprise",
    body: html`<div class="loglegend">
      ${ACTIONS.map(
        (action) => html`<div class="loglegend__item">
          <span class="auditaction auditaction--${TONE[action] ?? "muted"}">${ACTION_LABEL[action]}</span>
          <small>${data.audit.filter((e) => e.action === action).length} entries</small>
        </div>`,
      )}
    </div>`,
  })}

  <p class="fineprint fineprint--pad">
    CSV export writes exactly the rows on screen and quotes every field, so a comma in a business name cannot shift a column
    in someone's spreadsheet. Exports of the log are themselves not logged — reading is not a change.
  </p>
</div>`;
}
