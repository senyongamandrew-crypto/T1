# Hub Control Panel

The operator console for the Hax platform: the desk where the **platform** side
of the business is run — client shops, subscriptions, entitlements, maintenance
windows and the sync contract every spoke obeys.

It is a **separate product** from the shop app. Separate entry point, separate
bundle, separate stylesheet, separate storage, separate session. It imports
nothing from `app/`, `lib/`, `components/` or `types/`, and a bundle-budget check
fails the build if that ever changes. A cashier's screen must never be able to
grow a *suspend client* button.

---

## Run it

```bash
npm install
npm run build:hub          # esbuild → hub/dist/hub.js + hub/dist/hub.css
npm run serve:hub          # http://localhost:4173
```

For a self-contained folder you can zip and serve anywhere:

```bash
npm run build:hub:static   # → hub-static/{index.html,hub.js,hub.css,README.txt}
node scripts/serve-hub.mjs --dir hub-static --port 4173
```

Serve it over HTTP. Opening `index.html` from `file://` leaves the browser with
no `localStorage`, and the Hub will (correctly) refuse to pretend it saved
anything.

### Demo operators

| Role | Person | PIN | Can |
| --- | --- | --- | --- |
| Founder | Andrew Senyonga | `2468` | everything, including plan prices |
| Support | Aisha Nakato | `1357` | desk work: trials, grace, suspension, entitlements, maintenance |
| Auditor | Brian Ouma | `9012` | read only — sees everything, changes nothing |

The roster and PINs above exist **only** in local mode (`hub/src/core/seed.ts`).
Point the Hub at an API and the roster comes from the server; the bundle never
contains a credential.

---

## What is on each screen

| Screen | What it answers |
| --- | --- |
| **Overview** | How many clients, how much is recurring, who is on trial, in grace, suspended; a ranked call list; per-tenant heartbeat and latency; recent subscription movement; the plan mix; platform events. |
| **Customers** | The spoke registry: search by business, account number, owner, phone or district; filter by status, plan, health, district, maintenance; open any row for the inspector. |
| **Inspector** (drawer) | Profile and contacts, plan + billing cycle + renewal + grace + suspension reason, per-client entitlement overrides, maintenance window, sync health, internal notes, that client's audit history, and the destructive actions behind confirmations. |
| **Billing** | Plan tiers and their limits/features (editable by a founder, which bumps `plan.version`), all six subscription states as tabs, quick actions (renew, convert, suspend), and the next 30 days of renewals and trial expiries. |
| **Maintenance** | The platform-wide switch and per-client windows, with title, message, window, read-only vs blocked, admin preview, a preview of the notice the shop actually draws, and house rules. |
| **Sync contract** | The exact `hax.hub/v1` payload a client receives, a validator, a fleet-wide check, the field reference, the rules the spoke applies, and the release history. |
| **Audit log** | Every action, append-only: timestamp, operator and role, action, client scope, before/after. Search, filter, detail, CSV. |
| **Settings** | Your session, the data layer, the role/capability matrix, the operator roster, and how to point the Hub at a backend. |

Confirmations are mandatory for anything that changes access — suspension,
cancellation, reactivation, revoking a feature, clearing a maintenance window —
and each one shows what will change before it happens.

---

## Architecture

```
hub/
  index.html            entry document (links dist/hub.css + dist/hub.js)
  src/
    types.ts            the Hub's vocabulary — no shop-app types
    core/
      hub.ts            pure rules: entitlements, renewal arithmetic, KPIs,
                        maintenance resolution, payload building + validation,
                        search, permissions, CSV
      commands.ts       applyCommand(data, operator, command) → data + audit rows
      seed.ts           fourteen demo tenants, four plans, health, events, history
    data/
      adapter.ts        the HubAdapter interface + the REST contract
      local.ts          localStorage adapter (runs applyCommand in the browser)
      http.ts           REST adapter (same interface, network underneath)
    state/store.ts      observable store; screens never mutate state directly
    ui/                 shell, screens, modals, components, dom helpers
    styles.css          the Hub's own dark palette (nothing shared with the shop)
  server/schema.sql     reference Postgres schema, incl. append-only audit trigger
```

The important seam is `HubAdapter`:

```ts
load()               → { data, session }
signIn(pin)          → { session, data }
signOut()            → void
run(command)         → { data, audit, message, result? }
```

`applyCommand` is pure and shared by both adapters. It validates the operator's
role, validates the change, applies it, and returns the audit rows it produced.
There is no code path that changes a tenant without producing a row, which is
why the audit log is trustworthy rather than aspirational.

---

## Connecting a real backend

Add this before the bundle (or load the Hub with `?api=https://…` for a one-off):

```html
<script>
  window.HAX_HUB_API = {
    baseUrl: "https://hub-api.example.ug",
    auth: "cookie"            // "bearer" also supported; add token: "…"
  };
</script>
```

### Endpoints

All JSON, all HTTPS. Errors: `{ "error": "human sentence" }` with a 4xx status —
the Hub shows that sentence to the operator verbatim.

| Method & path | Body | Response |
| --- | --- | --- |
| `GET /state` | — | `{ data: HubData, session: Session \| null }` |
| `POST /session` | `{ pin }` | `{ session, data }` · `401 { error }` on a bad PIN |
| `DELETE /session` | — | `204` |
| `POST /commands` | `{ command }` | `{ data, audit, message, result? }` |
| `GET /operators` | — | `Operator[]` (founder scope) |

`HubData` is exactly the shape in `hub/src/core/commands.ts`:

```ts
{ operators, plans, tenants, platform, health, events, audit, releases }
```

### Command envelope

`POST /commands` accepts one of the commands typed in `hub/src/core/commands.ts`:

```json
{ "command": { "type": "subscription.suspend", "tenantId": "t-gg",
               "reason": "Invoice 44 is 30 days late" } }
```

Commands: `tenant.create`, `tenant.update`, `plan.create`, `plan.update`,
`plan.change`, `subscription.activate`, `subscription.extend_trial`,
`subscription.grace`, `subscription.suspend`, `subscription.reactivate`,
`subscription.cancel`, `entitlements.set`, `maintenance.set`,
`maintenance.platform`, `contract.test`.

**Apply them on the server with `applyCommand`.** It is framework-free TypeScript
with no browser dependencies; copy `hub/src/core/{hub,commands}.ts` and
`hub/src/types.ts` into your API, load the operator from the session (never from
the request body), and persist the returned `data` and `audit` in one
transaction. If you re-implement the rules instead, you now have two definitions
of "grace" and the audit log stops being evidence.

### Behaviour the server must keep

- **Operator identity comes from the session.** A command never names its actor.
- **The audit row is part of the transaction.** `hub/server/schema.sql` makes
  `audit_log` refuse `UPDATE` and `DELETE`, so immutability does not depend on
  route handlers being perfect.
- **Role checks are server-side.** The UI hides what a role cannot do; that is
  courtesy, not security. `can(role, capability)` is in `core/hub.ts`.
- **Pagination.** `GET /state` is fine for hundreds of tenants; past that, add
  `?cursor=` and return `page: { next }`. The store already re-renders from a
  snapshot, so a paged adapter only needs to append.
- **Clock skew.** Payload `expiresAt` is the server's clock; issue it server-side.

---

## The sync contract (`hax.hub/v1`)

The spoke polls (or is pushed) one small document and believes nothing else:

```json
{
  "schema": "hax.hub/v1",
  "issuedAt": "2026-12-06T09:14:00.000Z",
  "tenant": { "id": "t-gg", "accountNo": "HAX-1001", "name": "G&G Wholesale" },
  "subscription": {
    "status": "active", "planId": "plan-growth", "planTier": "growth",
    "renewalAt": "2026-12-17T00:00:00.000Z", "expiresAt": 1765013040000
  },
  "entitlements": {
    "features": ["pos", "inventory", "ledgers", "multi_unit", "growth", "tax", "team"],
    "branches": 2, "seats": 8, "planVersion": 6
  },
  "maintenance": {
    "active": false, "scope": "none", "title": null, "message": null,
    "endsAt": null, "allowAdminPreview": false, "readOnly": false
  },
  "digest": "3f8a1c02"
}
```

- **Derived, never stored twice.** Features = plan ∪ grants − revocations;
  maintenance = the stricter of the platform window and the client's window.
- **`expiresAt` is five minutes out.** A suspension reaches a shop while it is
  still open, without a flaky signal becoming a lockout.
- **Additive only.** New optional fields may appear; a breaking change becomes
  `hax.hub/v2` and both are served until every spoke has updated.
- **No business data leaves the shop.** The payload carries permission and a
  notice, not prices, customers or sales.

The Hub's **Sync contract** screen shows this object for any tenant, validates it
against the same rules the spoke enforces, and logs the validation.

---

## Tests

```bash
npm run check:hub          # jsdom: mounts the real app, signs in, and drives
                           # search → inspector → revoke → suspend → maintenance
                           # → billing → contract → audit → settings → sign-out
tsx --test tests/hub.test.ts   # the rules: permissions, lifecycle, payloads,
                               # filtering, KPIs, CSV, escaping, every screen
npx tsc --noEmit           # the whole repo, Hub included
```

`check:hub` is also the last gate in `npm run check:all`.

---

## Deployment

`scripts/build-hub.mjs` emits `hub/dist/` for local work and `hub-static/` for a
standalone copy. When the shop app is published to GitHub Pages, the same
workflow (`build:hub:static`) drops the Hub at:

```
https://senyongamandrew-crypto.github.io/T1/hub/
```

Two entry points, one repository, no shared bundle.

---

## Deliberately out of scope

- **No payment processing.** The Hub records that a subscription is active; the
  money arrives by MoMo, bank or cash and is reconciled elsewhere. Adding a
  gateway here would put card data in an operator console, which is the last
  place it should be.
- **No impersonation.** Operators do not sign in *as* a client. Support reads the
  client's registry row and its sync state; customer data stays in the shop.
- **No tenant-side screens.** Entitlement changes propagate as a payload, and the
  shop decides how to draw its own absence. There is no second UI to keep in step.
