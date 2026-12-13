# Access control, PINs and shift accountability

A Ugandan shop with more than one employee has three problems that a username and
a password do not solve:

1. **One phone, many hands.** The counter device is passed between the owner, two
   cashiers, a delivery boy and whoever is watching the shop at lunch. "Who sold
   this?" has no answer unless the app knows who was holding it.
2. **The same job title, different trust.** Not every cashier gives away
   discounts, and one of them receives the evening cement delivery because they
   are there when the lorry arrives.
3. **A four-digit PIN is a weak secret** typed in public, on a screen a customer
   can see. It is only safe if it is never stored, never reused across people,
   and locks itself after a handful of wrong guesses.

This document is the contract: what each role may do, how a PIN is verified, how
a session and a shift connect, and which records prove all of it afterwards.

The code that implements it:

| Layer | File |
| --- | --- |
| The matrix (single source of truth) | `lib/domain.ts` — `ROLE_PERMISSIONS`, `PERMISSIONS`, `PERMISSION_GROUPS`, `WRITE_PERMISSIONS` |
| Overrides and policy decisions | `lib/rbac.ts` — `can`, `effectivePermissions`, `discountDecision`, `canApprove`, `sanitiseOverrides` |
| Hashing | `lib/auth/sha256.ts`, `lib/auth/pin.ts` |
| Storage and behaviour | `lib/db/staff.ts` |
| Schema | `lib/db/schema.ts` (Dexie v12), `supabase/migrations/0015_rbac.sql` |
| Screens | `features/team/team-screen.tsx`, `features/audit/audit-screen.tsx`, `features/pos/staff-switch.tsx`, `components/rbac/*` |
| Proof | `tests/rbac.test.ts`, `scripts/check-rbac.ts` |

---

## 1 · The five roles

Role ids in the database and the code are `owner`, `manager`, `cashier`,
`stock_clerk` and `auditor` (`USER_ROLES` in `lib/domain.ts`; the Postgres enum is
`user_role`, extended by `0015`).

| Role | In one sentence | Holds |
| --- | --- | --- |
| **Owner** | Can fix anything, including the things nobody else may touch | all 34 permissions |
| **Manager / Store manager** | Runs the shop floor: sells, discounts, voids, receives, counts, cashes up | 27 permissions — everything except profit, tax configuration, staff and settings |
| **Cashier / POS operator** | Sells, looks up stock, opens and closes their own drawer | 9 permissions — no cost, no voids, no discounts above the limit |
| **Stock clerk** | Receives deliveries, counts shelves, moves stock between branches | 9 permissions — and **cannot sell** |
| **Auditor** | Reads the books, changes nothing | 10 permissions, **zero** of them writes |

The matrix is data, not prose: `ROLE_PERMISSIONS` in `lib/domain.ts` is what the
app enforces, and `scripts/check-rbac.ts` asserts the four invariants that keep it
sane:

- the owner holds **every** permission (there is always someone who can unlock it);
- nobody but the owner holds `staff.manage` or `settings.manage`;
- the auditor holds **no** permission in `WRITE_PERMISSIONS`;
- every cashier permission is also a manager permission (a cashier is strictly weaker).

### The full matrix

`●` = held by the role. `○` = not held, but a manager's PIN can approve it.
`+` = can only be granted per person (never by role).

| Permission | Owner | Manager | Cashier | Stock clerk | Auditor |
| --- | :-: | :-: | :-: | :-: | :-: |
| `sale.create` | ● | ● | ● | | |
| `sale.discount` | ● | ● | ○ | | |
| `sale.void` | ● | ● | ○ | | |
| `sale.view_history` | ● | ● | ● | | ● |
| `product.view` | ● | ● | ● | ● | ● |
| `product.view_cost` | ● | ● | | | ● |
| `product.create` | ● | ● | | ● | |
| `product.edit` | ● | ● | | ● | |
| `product.delete` | ● | | | | |
| `product.price_edit` | ● | ● | ○ | | |
| `stock.view` | ● | ● | ● | ● | ● |
| `stock.adjust` | ● | ● | ○ | ● | |
| `stock.receive` | ● | ● | ○ | ● | |
| `stock.transfer` | ● | ● | | ● | |
| `supplier.order` | ● | ● | | ● | |
| `credit.give` | ● | ● | ● | | |
| `credit.view` | ● | ● | | | ● |
| `credit.writeoff` | ● | ● | ○ | | |
| `expense.create` | ● | ● | ○ | | |
| `expense.view` | ● | ● | | | ● |
| `shift.open` | ● | ● | ● | | |
| `shift.close` | ● | ● | ● | | |
| `momo.reconcile` | ● | ● | | | |
| `efris.submit` | ● | ● | | | |
| `escrow.release` | ● | ● | ● | | |
| `report.view` | ● | ● | | ● | ● |
| `report.profit` | ● | | | | ● |
| `tax.view` | ● | | | | ● |
| `tax.configure` | ● | | | | |
| `tax.export` | ● | | | | |
| `customer.create` | ● | ● | ● | | |
| `staff.manage` | ● | + | | | |
| `settings.manage` | ● | + | | | |
| `audit.view` | ● | ● | | | ● |

`○` marks the six **overridable** permissions (`OVERRIDABLE_PERMISSIONS`): the
counter emergencies a manager can approve with their PIN without handing anybody
the permission itself.

### Why the stock clerk exists

Every shop with a delivery has somebody who is not a cashier taking stock in. The
alternative — making them a manager — hands the till, the voids and the cost
prices to a person whose job is counting bags of cement. The stock clerk is the
smallest role that can receive, count, transfer and fix the catalogue without
selling a thing, and without seeing what the shop paid.

### Why the auditor exists

An accountant, a lender's field officer, the owner's spouse: people who must see
the books — including margin and the tax return — and must never change a row.
The auditor holds `report.profit`, `product.view_cost`, `tax.view` and
`audit.view`, and no write permission at all.

---

## 2 · Per-person exceptions

A role is a starting point. `users_roles.permission_overrides` is
`{"granted": [...], "revoked": [...]}` and `effectivePermissions(role, overrides)`
applies it on top of the matrix — never instead of it.

- **Grant** is how one trusted cashier receives the evening delivery
  (`stock.receive`) without a sixth role existing.
- **Revoke** is how one manager stops voiding sales (`sale.void`) without losing
  the rest of the job.
- **`staff.manage` and `settings.manage` can never be granted** this way
  (`sanitiseOverrides` strips them, and `0015` refuses the shape): a permission
  that can grant permissions is a privilege escalation with a friendly UI.
- Unknown permission strings are dropped on write, so an old override from a
  previous build cannot resurrect a permission that no longer exists.

The team screen shows the role's permissions pre-ticked and marks each exception
("allowed extra" / "removed"), so the owner is always reading *the role plus this
person*, not a flat list that hides which part came from where.

---

## 3 · The PIN

**Four digits, chosen by the owner in person, never stored in clear.**

```
salt       = sha256("hax:pin:v1:" + staff_id).slice(0, 32)
hash       = sha256(hex) iterated 6,000 times over (salt + pin)
stored     = { pin_hash: hex(64), pin_salt: 32, pin_iterations: 6000 }
readable   = pin_hint — the last two digits only
```

Why this shape:

- **Salted per person** — the same PIN on two staff rows hashes differently, so a
  stolen database cannot be scanned for "who chose 1234".
- **Iterated 6,000 times** — a phone can verify one PIN in a few milliseconds; a
  GPU guessing all 10,000 PINs against a salt has to do 60 million rounds.
- **Only the last two digits are kept in clear** — enough for the owner to say
  "yours ends in 21", useless to anyone else.

### Lockout

| | |
| --- | --- |
| Attempts before lock | **5** (`PIN_MAX_ATTEMPTS`) |
| Lock duration | **5 minutes** (`PIN_LOCK_MINUTES`) |
| Counter scope | **per staff, not per device** — handing the phone to a colleague does not reset somebody's attempts |
| On success | counter and lock are cleared |
| Every failure | writes a `pin_failed` audit row (`entity_label`: `Wrong PIN · <name>`, `after`: `{attempts, locked_until}`) |

Five `pin_failed` rows on a quiet afternoon is the signal that somebody is
guessing. The audit screen filters on exactly that.

### Where a PIN is asked for

| Flow | Component | Result |
| --- | --- | --- |
| Sign in on a shared counter phone | `features/pos/staff-switch.tsx` → `PinLockScreen` | opens a session (`started_by: "pin"`), closes the previous one |
| Switch person without signing out | `features/pos/staff-switch.tsx` → `StaffSwitchBar` | same, from the chip row at the top of the till |
| Approve a restricted action | `components/rbac/manager-override-dialog.tsx` | writes an `approval` row naming **both** people |
| Reset somebody's PIN | `features/team/team-screen.tsx` | `staff_change` audit row, never the PIN |

---

## 4 · Sessions: who is holding the phone

`staff_sessions` (Dexie v12, `0015_rbac.sql`) is one row per person per device per
stretch of time:

| Column | Meaning |
| --- | --- |
| `staff_id`, `staff_name`, `role` | who — name and role **denormalised**, so the trail still reads correctly after a transfer or a role change |
| `device_id` | which phone |
| `started_by` | `pin` (typed), `switch` (handover on an unlocked screen), `auto` (restored on boot) |
| `started_at`, `ended_at`, `ended_reason` | when — `signed_out`, `switched`, `inactive`, `closed` |
| `approved_by`, `note` | who let it happen, and why |

Rules enforced in `lib/db/staff.ts` and by a partial unique index in SQL:

1. **One open session per device.** The till's drawer belongs to exactly one person.
   A second sign-in *closes* the first with `ended_reason: 'switched'`.
2. **Sessions are never deleted.** An end is a timestamp, not a delete — the same
   rule as `audit_logs`.
3. **Deactivation ends the session.** `setStaffActive(false)` closes the open
   session in the same transaction: an ex-employee still holding the phone must
   not finish the sale they were on.
4. **The device remembers the last person**, not the person it was first set up
   for. On boot the provider adopts the open session's staff row.

### The shared-device switch (optional)

`businesses.settings.shared_device` decides how strict the till is:

- **on** — the counter sits behind the PIN pad whenever no session is open
  (`PinLockScreen`), and every handover is a recorded session;
- **off** (the default, `DEFAULT_SHARED_DEVICE`) — the signed-in person may switch
  freely, which is right for a kiosk with one operator, and the switch is still
  recorded.

Nothing about it is mandatory by design. A shop that never turns it on still gets
sessions, approvals and the audit trail.

---

## 5 · Manager override

A cashier who hits a limit gets a dialog, not a dead button and not an admin
screen.

```
discountDecision({ role, overrides, amount, limit })
  → "allowed"        (amount ≤ settings.discount_limit, default 2,000)
  → "needs_approval" (above it, and the person does not hold sale.discount)
  → "denied"
```

`canApprove(role, permission)` decides who may be that manager:

| Permission | Owner | Manager |
| --- | :-: | :-: |
| `sale.void` | ● | ● |
| `sale.discount` | ● | ● |
| `product.price_edit` | ● | ● |
| `stock.adjust` | ● | ● |
| `credit.writeoff` | ● | ● |
| `expense.create` | ● | ● |
| anything else (staff, settings, tax) | ● | |

**The cashier never picks a name.** They hand the phone over; whoever is senior
types *their own* PIN; the app works out who they are by trying the PIN against
everyone who could plausibly approve. A typo in that flow is **not** charged
against anyone's attempt counter (`countFailure: false`) — otherwise one fat
finger would lock out the whole management team — but the refusal is still
recorded as a `pin_failed` row.

The result is written once, as an `approval` row:

```json
{
  "action": "approval",
  "actor_id": "usr_cashier_brian",
  "entity_label": "Namuli Patricia approved sale.discount for Okello Brian",
  "approved_by": "usr_manager",
  "approved_by_name": "Namuli Patricia",
  "reason": "12,000 off a 45,000 bill",
  "session_id": "sess_..."
}
```

…and the sale carries it too (`sales.approved_by`, `sales.approved_by_name`) so a
report can answer "how much was discounted under whose authority?" without
reading the log.

### Discounts on the bill

A discount is a *cart* decision, a price is a *product* decision.
`allocateDiscount(lines, amount)` spreads the discount across the lines in
proportion to their value (remainder to the largest line), so the parts always
add back to the discount exactly, and `cartTotals(lines, discount)` extracts VAT
from the **discounted** amount — 100,000 sold instead of 118,000 contains 15,254
of tax, not 18,000.

---

## 6 · The audit trail

`audit_logs` is append-only in the app (`lib/db/*` only ever `put`s a new row) and
in the database (`fn_immutable()` on UPDATE and DELETE). `0015` adds the two facts
the log was missing:

| Column | Answers |
| --- | --- |
| `session_id` | which staff session the action happened in |
| `approved_by`, `approved_by_name` | which manager's PIN allowed it |

Rendered at `/audit` (permission `audit.view`, so managers and auditors — not the
people the log is about), filterable by family, person and free text, exportable
as CSV. The screen has no edit, no delete and no "clear", because there is no
code path that would work.

### Actions this release added

| Action | Written when |
| --- | --- |
| `pin_login` | a PIN sign-in succeeded (with `session_id`) |
| `pin_failed` | a PIN did not match, including an unmatched override attempt |
| `session_start` / `session_end` | a session opened or closed — `started_by` is on the row |
| `approval` | a manager approved a restricted action |
| `staff_change` | a staff row was added, activated, deactivated or re-PINned |
| `permission_override` | a role or overrides changed, with `before` and `after` |

Every row already carried `actor_id`, `actor_name`, `actor_role`, `device_id`,
`created_at`, `before` and `after`; nothing was removed to make room.

---

## 7 · Shifts, drawer and float

`shifts` now names its sessions: `opened_session_id`, `closed_session_id`, and
`session_id` for "the session that touched it last". A shift handed over between
two people therefore shows both names rather than the last one.

Open / close keeps its existing contract (`0003_shifts.sql`): expected cash is
recomputed **server-side** from payments and petty cash, `VARIANCE_THRESHOLD` is
5,000 UGX, a variance above it needs a reason, and `requiresReview` is true for a
cashier. What is new is that the close is stamped with the session it happened in
and the device it happened on, so a short drawer has a person, not a phone.

---

## 8 · What a shop actually sees

| Where | What changed |
| --- | --- |
| Till (`/sell`) | A staff bar at the top: who is on, since when, one tap to switch. On a shared device with nobody signed in, the till is a PIN pad. |
| Till — discount | "Add discount" on the cart; above the limit it opens the manager dialog instead of failing. |
| Team (`/team`) | The five roles, each person's effective access, the matrix with per-person exceptions, PIN reset, deactivate, and recent shifts. |
| Audit (`/audit`) | The trail, filterable and exportable, with an "Immutable" badge and no destructive controls. |
| Settings → Counter security | Shared-device lock, the cashier's discount limit, and "manager approval for voids" — all optional. |
| Nav | `Team` and `Audit trail` appear only for people who hold `staff.manage` / `audit.view`. |

### Demo PINs

The sample shop ships with a PIN for everybody, so the flows can be tried:

| Person | Role | Phone | PIN |
| --- | --- | --- | --- |
| Ssemakula Andrew | Owner | +256772123456 | `2468` |
| Namuli Patricia | Manager | +256782123456 | `1357` |
| Okello Brian | Cashier | +256701123456 | `4321` |
| Nakato Joan | Cashier | +256752123456 | `4321` |
| Kato Abel | Stock clerk | +256701884566 | `5678` |
| Were Sarah | Auditor | +256774200118 | `9012` |

Set them for real from **Team → PIN**; the seed's PINs are demo data and are
replaced on the first reset.

---

## 9 · Failure modes, on purpose

| Situation | What happens |
| --- | --- |
| Shared device, nobody signed in | The till is replaced by the PIN pad — not an overlay. The last customer's prices are not readable behind a blur |
| Wrong PIN | The dots clear, the message says how many tries are left, `pin_failed` is recorded |
| Fifth wrong PIN | That person is locked for five minutes. Colleagues are unaffected |
| Cashier tries to discount 12,000 | The manager dialog opens. Nothing is silently ignored |
| Manager not available | The dialog can be dismissed; nothing was charged, nothing was discounted |
| Cashier's PIN typed into the manager dialog | Refused, and the attempt is logged — not charged to anyone's counter |
| Last owner demoted | Refused (`last_owner`): a shop must keep someone who can hand access out |
| Deactivate someone mid-shift | Their session ends in the same transaction |
| Old app reads a v11 database | Dexie v12 is additive; `STORES_V11` stays frozen and the upgrade runs once |
| Old override references a removed permission | Dropped on write (`sanitiseOverrides`) |

---

## 10 · Proof

```bash
npx tsx --test tests/rbac.test.ts   # hashing, lockout, matrix, overrides, sessions, approvals
npx tsx scripts/check-rbac.ts       # the same on a seeded shop, plus the files and the SQL
```

The unit tests pin the rules; the script pins the wiring on a real (fake)
IndexedDB — a PIN moving the till from one person to another, a lockout that
touches one row, an approval that names both people, and a trail that contains
every one of those facts.
