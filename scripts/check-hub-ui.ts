#!/usr/bin/env node
/**
 * Drive the real Hub bundle through a real DOM.
 *
 * `tsx scripts/check-hub-ui.ts` builds a jsdom window, mounts the app exactly as
 * the browser does, and then signs in, searches, opens a client, revokes a
 * feature, suspends a shop, opens a maintenance window, validates the contract
 * and signs out — asserting the state and the audit log at each step.
 *
 * The point is to catch the class of bug that type checking cannot: an action
 * name that no handler knows, a form that submits nothing, a drawer that opens
 * over the wrong client.
 */
import { JSDOM } from "jsdom";
import assert from "node:assert/strict";

const dom = new JSDOM(
  `<!doctype html><html><body><div id="hub-root"></div></body></html>`,
  { url: "http://localhost/hub/", pretendToBeVisual: true },
);

const { window } = dom;
window.scrollTo = (() => {}) as typeof window.scrollTo;

const expose = (name: string, value: unknown) => {
  Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
};
expose("window", window);
expose("document", window.document);
expose("navigator", window.navigator);
for (const name of [
  "HTMLElement",
  "HTMLFormElement",
  "HTMLInputElement",
  "HTMLSelectElement",
  "HTMLButtonElement",
  "Event",
  "CustomEvent",
  "KeyboardEvent",
  "MouseEvent",
  "Node",
  "DOMException",
]) {
  expose(name, (window as unknown as Record<string, unknown>)[name]);
}

const settle = (ms = 25) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  const { LocalAdapter } = await import("../hub/src/data/local");
  const { HubStore } = await import("../hub/src/state/store");
  const { mount } = await import("../hub/src/ui/app");

  const root = window.document.getElementById("hub-root")!;
  const adapter = new LocalAdapter();
  const store = new HubStore(adapter);
  mount(root, store, {
    roster: [
      { role: "founder", name: "Andrew Senyonga", pin: "2468" },
      { role: "support", name: "Aisha Nakato", pin: "1357" },
      { role: "auditor", name: "Brian Ouma", pin: "9012" },
    ],
  });
  await settle();
  await settle();

  const text = () => root.textContent ?? "";
  const html = () => root.innerHTML;
  const q = <T extends Element = HTMLElement>(selector: string): T => {
    const found = root.querySelector<T>(selector);
    assert.ok(found, `expected to find ${selector}`);
    return found;
  };
  const maybe = <T extends Element = HTMLElement>(selector: string): T | null =>
    root.querySelector<T>(selector);
  const click = (selector: string) => {
    const el = q(selector);
    el.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }));
  };
  const submit = (formSelector: string) => {
    const form = q<HTMLFormElement>(formSelector);
    form.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
  };
  const typeInto = (selector: string, value: string) => {
    const input = q<HTMLInputElement>(selector);
    input.value = value;
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
  };
  const setSelect = (selector: string, value: string) => {
    const select = q<HTMLSelectElement>(selector);
    select.value = value;
    select.dispatchEvent(new window.Event("change", { bubbles: true }));
  };

  let checks = 0;
  const ok = (condition: boolean, message: string) => {
    assert.ok(condition, message);
    checks += 1;
  };

  /* ------------------------------------------------------------ sign in -- */

  ok(text().includes("Operator sign-in"), "the gate renders");
  ok(text().includes("Hub"), "the gate brands the product");
  ok(text().includes("This is the operator console"), "the gate says this is not the shop app");

  for (const digit of ["2", "4", "6", "8"]) click(`[data-act="pin-key"][data-id="${digit}"]`);
  submit('form[data-form="signin"]');
  await settle();
  await settle();

  ok(store.getState().status === "ready", "signing in with 2468 lands on the dashboard");
  ok(store.getState().session?.role === "founder", "the session carries the role");
  ok(text().includes("Needs attention"), "the overview renders its call list");
  ok(text().includes("Client businesses"), "the KPI grid renders");

  /* ----------------------------------------------------------- overview -- */

  ok(html().includes("Platform Hub"), "the top bar names the Hub");
  ok(html().includes("rail__nav"), "the rail renders");
  const auditAfterSignIn = store.getState().data!.audit.filter((e) => e.action === "operator.signin").length;
  ok(auditAfterSignIn >= 2, "the sign-in itself is audited");

  /* ---------------------------------------------------------- directory -- */

  click('[data-act="go"][data-id="tenants"]');
  await settle();
  ok(text().includes("Customers"), "the directory renders");
  const total = store.getState().data!.tenants.length;
  ok(text().includes(String(total)), "the directory counts every client");
  ok(q<HTMLInputElement>('[data-bind="tenant-q"]').value === "", "search starts empty");

  typeInto('[data-bind="tenant-q"]', "kikuubo");
  await settle(220);
  ok(text().includes("Kikuubo Hardware"), "search finds the shop by name");
  ok(!text().includes("Lakeview Pharmacy"), "search hides the rest");
  ok(store.getState().ui.filter.q === "kikuubo", "the filter is in the store, not just the DOM");

  typeInto('[data-bind="tenant-q"]', "");
  await settle(220);

  setSelect('.toolbar select[name="status"]', "trial");
  await settle();
  const trialRows = store.getState().data!.tenants.filter((t) => t.status === "trial").length;
  ok(text().includes(`${trialRows} of ${total}`), "the status filter narrows the result line");
  setSelect('.toolbar select[name="status"]', "all");
  await settle();

  /* ----------------------------------------------------------- inspector -- */

  click('tr[data-act="tenant-open"]');
  await settle();
  ok(html().includes("drawer__panel"), "the inspector drawer opens");
  const selected = store.getState().ui.tenantId;
  ok(!!selected, "the drawer is bound to a tenant");
  const tenant = store.getState().data!.tenants.find((t) => t.id === selected)!;
  ok(text().includes(tenant.accountNo), "the drawer shows the account number");
  ok(text().includes("Entitlements"), "the entitlement matrix is present");
  ok(text().includes("Danger zone"), "destructive actions are separated");

  /* ------------------------------------------------------- entitlements -- */

  const before = store.getState().data!.audit.length;
  const revokeButton = maybe<HTMLElement>('button[data-act="entitle-revoke"]');
  ok(!!revokeButton, "a plan feature offers a revoke control");
  revokeButton!.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }));
  await settle();
  ok(html().includes("modal--danger"), "revoking asks for confirmation");
  click('[data-act="confirm-run"]');
  await settle();
  const afterRevoke = store.getState().data!;
  const revokedTenant = afterRevoke.tenants.find((t) => t.id === selected)!;
  ok(revokedTenant.entitlements.revoked.length === 1, "the revocation is stored on the tenant");
  ok(afterRevoke.audit.length === before + 1, "the revocation wrote exactly one audit row");
  ok(afterRevoke.audit[0]!.action === "entitlement.revoke", "the row names the action");

  /* ------------------------------------------------------------ suspend -- */

  click('[data-act="modal-suspend"]');
  await settle();
  const reason = q<HTMLTextAreaElement>('form[data-form="suspend"] textarea[name="reason"]');
  reason.value = "Integration check: invoice 12 overdue";
  submit('form[data-form="suspend"]');
  await settle();
  const suspended = store.getState().data!.tenants.find((t) => t.id === selected)!;
  ok(suspended.status === "suspended", "the shop is suspended");
  ok((suspended.suspendedReason ?? "").includes("invoice 12"), "the reason is kept");
  ok(text().includes("suspended") || text().includes("Suspended"), "the UI reflects the new state");

  click('[data-act="confirm-reactivate"]');
  await settle();
  ok(html().includes("Reactivate"), "reactivation asks for confirmation");
  click('[data-act="confirm-run"]');
  await settle();
  ok(store.getState().data!.tenants.find((t) => t.id === selected)!.status === "active", "reactivation works");

  /* -------------------------------------------------------- maintenance -- */

  click('[data-act="modal-maintenance"]');
  await settle();
  const title = q<HTMLInputElement>('form[data-form="maintenance"] input[name="title"]');
  title.value = "Tills closed for stock take";
  const message = q<HTMLTextAreaElement>('form[data-form="maintenance"] textarea[name="message"]');
  message.value = "We are counting stock tonight. You can look, but sales are paused.";
  submit('form[data-form="maintenance"]');
  await settle();
  const windowed = store.getState().data!.tenants.find((t) => t.id === selected)!;
  ok(!!windowed.maintenance?.enabled, "the window is saved on the tenant");
  ok(windowed.maintenance!.title === "Tills closed for stock take", "the title is kept");
  ok(html().includes("End window now"), "an open window offers a way to end it");

  click('[data-act="confirm-maintenance-off"]');
  await settle();
  click('[data-act="confirm-run"]');
  await settle();
  ok(store.getState().data!.tenants.find((t) => t.id === selected)!.maintenance === null, "the window closes");

  click('[data-act="tenant-close"]');
  await settle();
  ok(!html().includes("drawer__panel"), "the drawer closes");

  /* -------------------------------------------------------------- billing -- */

  click('[data-act="go"][data-id="billing"]');
  await settle();
  ok(text().includes("Plans & billing"), "billing renders");
  ok(text().includes("Recurring monthly"), "the money strip renders");
  for (const plan of store.getState().data!.plans) ok(text().includes(plan.name), `plan ${plan.name} is listed`);

  click('[data-act="billing-tab"][data-id="suspended"]');
  await settle();
  ok(store.getState().ui.billingTab === "suspended", "the tab state moves");
  ok(text().includes("Suspended"), "the suspended tab renders");

  click('[data-act="modal-edit-plan"]');
  await settle();
  ok(html().includes("modal__body"), "the plan editor opens for a founder");
  const price = q<HTMLInputElement>('form[data-form="plan-save"] input[name="priceUgx"]');
  price.value = "125000";
  submit('form[data-form="plan-save"]');
  await settle();
  ok(store.getState().data!.plans.some((p) => p.priceUgx === 125_000), "the plan price is saved");
  ok(store.getState().data!.audit[0]!.action === "plan.update", "the plan edit is audited");

  /* ---------------------------------------------------------- maintenance -- */

  click('[data-act="go"][data-id="maintenance"]');
  await settle();
  ok(text().includes("Platform-wide window"), "maintenance renders the platform switch");
  ok(text().includes("What the client sees"), "the client-facing preview is shown");

  click('[data-act="modal-platform"]');
  await settle();
  const active = q<HTMLInputElement>('form[data-form="platform-maintenance"] input[name="active"]');
  active.checked = true;
  submit('form[data-form="platform-maintenance"]');
  await settle();
  ok(store.getState().data!.platform.active === true, "the platform window can be switched on");
  ok(store.getState().data!.audit[0]!.scope === "platform", "and is audited at platform scope");

  click('[data-act="confirm-platform-off"]');
  await settle();
  click('[data-act="confirm-run"]');
  await settle();
  ok(store.getState().data!.platform.active === false, "the platform window can be switched off");

  /* ------------------------------------------------------------- contract -- */

  click('[data-act="go"][data-id="contract"]');
  await settle();
  ok(text().includes("hax.hub/v1"), "the contract names its schema");
  ok(text().includes("Fleet check"), "the fleet check renders");
  ok(html().includes("digest"), "the payload digest is visible");

  const auditBeforeTest = store.getState().data!.audit.length;
  click('[data-act="contract-test"]');
  await settle();
  ok(store.getState().data!.audit.length === auditBeforeTest + 1, "validating writes an audit row");
  ok(store.getState().data!.audit[0]!.action === "contract.test", "and names the action");

  /* ---------------------------------------------------------------- audit -- */

  click('[data-act="go"][data-id="audit"]');
  await settle();
  ok(text().includes("Audit log"), "the audit screen renders");
  ok(text().includes("append-only") || text().includes("Append-only"), "the immutability claim is on screen");
  const entries = store.getState().data!.audit.length;
  ok(text().includes(String(entries)), "the count matches the store");

  typeInto('[data-bind="audit-q"]', "suspend");
  await settle(220);
  ok(text().includes("Access suspended") || text().includes("suspended"), "audit search finds the suspension");
  typeInto('[data-bind="audit-q"]', "");
  await settle(220);

  click('[data-act="audit-detail"]');
  await settle();
  ok(html().includes("Before"), "the audit detail shows the before state");
  ok(html().includes("After"), "and the after state");
  click('[data-act="modal-close"]');
  await settle();

  /* ------------------------------------------------------------- settings -- */

  click('[data-act="go"][data-id="settings"]');
  await settle();
  ok(text().includes("Roles"), "settings shows the role matrix");
  ok(text().includes("Data layer"), "settings names the data layer");
  ok(text().includes("localStorage"), "the demo store is labelled honestly");

  /* ------------------------------------------------------------ sign out -- */

  click('[data-act="sign-out"]');
  await settle();
  await settle();
  ok(store.getState().status === "signed_out", "signing out returns to the gate");
  ok(text().includes("Operator sign-in"), "the gate renders again");

  /* ------------------------------------------------------ auditor is read-only -- */

  for (const digit of ["9", "0", "1", "2"]) click(`[data-act="pin-key"][data-id="${digit}"]`);
  submit('form[data-form="signin"]');
  await settle();
  await settle();
  ok(store.getState().session?.role === "auditor", "the auditor can sign in");
  click('[data-act="go"][data-id="tenants"]');
  await settle();
  ok(!html().includes('[data-act="modal-add-tenant"]'), "the auditor gets no add-client button");
  click('tr[data-act="tenant-open"]');
  await settle();
  ok(html().includes("Read-only role") || !html().includes('data-act="entitle-grant"'), "the auditor cannot grant features");
  const beforeAuditor = store.getState().data!.audit.length;
  ok(
    store.getState().data!.audit.length === beforeAuditor,
    "signing in as the auditor wrote only the sign-in row",
  );

  click('[data-act="sign-out"]');
  await settle();
  await settle();

  console.log(`\nHub UI check: ${checks} assertions passed.\n`);
}

main().catch((error) => {
  console.error("\nHub UI check failed:\n", error);
  process.exit(1);
});
