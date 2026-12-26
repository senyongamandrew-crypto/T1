# Access control, passkeys and shift accountability

A Ugandan shop with more than one employee has three problems that a username and
a password do not solve:

1. **One phone, many hands.** The counter device is passed between the owner, two
   cashiers, a delivery boy and whoever is watching the shop at lunch. "Who sold
   this?" has no answer unless the app knows who was holding it.
2. **The same job title, different trust.** Not every cashier gives away
   discounts, and one of them receives the evening cement delivery because they
   are there when the lorry arrives.
3. **A secret typed in public has to be strong** — the customer at the counter
   can read the screen. Four digits are ten thousand guesses and half a shop
   picks the same handful, so the credential is a six-plus-character passkey,
   never stored in clear, and it locks itself after five wrong guesses.

This document is the contract: what each role may do, how a passkey is verified, how
a session and a shift connect, and which records prove all of it afterwards.

The code that implements it:

| Layer | File |
| --- | --- |
| The matrix (single source of truth) | `lib/domain.ts` — `ROLE_PERMISSIONS`, `PERMISSIONS`, `PERMISSION_GROUPS`, `WRITE_PERMISSIONS` |
| Overrides and policy decisions | `lib/rbac.ts` — `can`, `effectivePermissions`, `discountDecision`, `canApprove`, `sanitiseOverrides` |
| Hashing | `lib/auth/password.ts` (PBKDF2) · `lib/auth/pin.ts` (legacy verify only) |
| Storage and behaviour | `lib/db/staff.ts` · `lib/staff/titles.ts` (operator vocabulary) |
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

## 3 · The passkey

**Six or more characters, chosen by the person, hashed with PBKDF2-SHA-256.**

```
salt       = 16 random bytes, base64 — one per person, generated at creation
hash       = PBKDF2-SHA-256(passkey, salt, 120,000 iterations)
stored     = { pin_hash: hex(64), pin_salt: base64, pin_algo: "pbkdf2-sha256" }
readable   = pin_hint — the last two characters only
```

Why this shape:

- **A passkey, not four digits.** `1234` is one of ten thousand guesses; every
  four-digit PIN in a shop is effectively one of a handful of values. The field
  now asks for letters and numbers, and the policy refuses the obvious ones
  (all one character, eight digits or fewer, a short blocklist).
- **Salted per person, at random.** The same passkey on two staff rows hashes
  differently, so a copied database cannot be scanned for a shared secret.
- **PBKDF2 with 120,000 iterations.** Chosen because it is what `crypto.subtle`
  gives on the phones this app actually runs on, and it is slow enough to make
  guessing expensive without making a keypad feel broken.
- **The eye toggle.** A hidden field plus a long credential is how people end up
  with typos and resets. Showing what was typed is part of the policy, not a
  convenience.

The legacy `sha256-chain-v1` hasher and the four-digit PIN policy still exist in
`lib/auth/pin.ts` **only to verify rows written before this release**. A legacy
secret verifies once and the session is flagged `needsUpgrade`; the next passkey
set clears it. Nothing new is ever hashed the old way.

### Lockout

| | | |
| --- | --- | --- |
| Attempts before lock | **5** (`PASSWORD_MAX_ATTEMPTS`) |
| Lock duration | **60 seconds** (`PASSWORD_LOCK_SECONDS`) |
| Counter scope | **per staff, not per device** — handing the phone to a colleague does not reset somebody's attempts |
| On success | counter and lock are cleared |
| Every failure | writes an audit row — `password_failed` for a passkey, `pin_failed` for a legacy PIN (`after`: `{attempts, locked_until}`) |

An owner resetting somebody else's passkey confirms **their own** passkey, and a
typo there does not count against them: the actor's attempt is recorded with
`countFailure: false`, so a mistyped confirmation cannot lock the owner out of
their own shop.

### Where a passkey is asked for

| Flow | Component | Result |
| --- | --- | --- |
| Open the drawer (start a shift) | `features/pos/shift-gate.tsx` → `ShiftGate` | signs the person in, opens the shift with their float |
| Hand the till over mid-shift | `features/pos/shift-gate.tsx` → `SwitchOperatorDialog` | opens a new session, keeps the same drawer |
| Sign in on a shared counter phone | `features/pos/staff-switch.tsx` → `PinLockScreen` | opens a session (`started_by: "pin"`), closes the previous one |
| Set / reset somebody's passkey | `features/team/team-screen.tsx` → `PasswordResetDialog` | owner or manager types **their own** passkey; `password_change` audit row, never the secret |
| Approve a restricted action | `components/rbac/manager-override-dialog.tsx` | writes an `approval` row naming **both** people |

---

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
types *their own* passkey; the app works out who they are by trying it against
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
| `pin_login` | a sign-in succeeded (with `session_id`; labelled legacy when the secret was a PIN) |
| `pin_failed` | a PIN did not match, including an unmatched override attempt |
| `session_start` / `session_end` | a session opened or closed — `started_by` is on the row |
| `approval` | a manager approved a restricted action |
| `staff_change` | a staff row was added, activated, deactivated, re-titled or given a new passkey |
| `password_change` | somebody's passkey was set or reset (never the secret itself) |
| `password_failed` | a passkey did not match — the guessing signal |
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
cashier. The close is stamped with the session it happened in and the device it
happened on, so a short drawer has a person, not a phone.

**Selling is gated on an open shift.** With no shift, `/sell` shows the gate —
who is on the till, their passkey, the opening float — and the product grid is
not rendered. Once open, the banner reads *On Shift: [name] ([operator label])
· since [time] · Float UGX [amount]* and offers **Switch** (person changes,
drawer stays) and **End shift / Cash-up**.

Cash-up computes the same numbers the banner uses, from one implementation
(`lib/shifts.ts`):

```
Expected cash = opening float + cash in − cash out − petty cash
Variance      = actual cash counted − expected
```

`Balanced` inside the tolerance, otherwise `Shortage UGX n` / `Overage UGX n`,
and a variance at or above 5,000 UGX demands a reason before the shift closes.
The verdict goes to the shift row and the audit trail; a flagged close says so
on the way out.

**Every money row carries the drawer.** `sales.shift_id` and `sales.operator_id`
are stamped at completion from the open shift and the signed-in session — looked
up rather than passed in by the screen, so a bill rung from a second surface
lands in the same cash-up. Voids, refunds, discounts, write-offs and drawer
cash-outs are already audit rows with the actor and the session; the shift id on
the sale is what ties a receipt to the cash it belongs to.

---

## 8 · What a shop actually sees

| Where | What changed |
| --- | --- |
| Till (`/sell`) | A drawer banner: who is on, their operator label, since when, the float — and two buttons, Switch and Cash-up. With no shift open the till is the gate, not a product grid. |
| Till — discount | "Add discount" on the cart; above the limit it opens the manager dialog instead of failing. |
| Team (`/team`) | The five roles, each person's effective access, the matrix with per-person exceptions, passkey reset (owner/manager only, confirming their own), a per-person job title, deactivate, and recent shifts. |
| Audit (`/audit`) | The trail, filterable and exportable, with an "Immutable" badge and no destructive controls. |
| Settings → Counter security | Shared-device lock, the cashier's discount limit, and "manager approval for voids" — all optional. |
| Settings → Name for the counter | The shop-wide word for the operator ("Bartender", "Dispenser", "Pump Attendant"), with the category's suggestions as chips. |
| Onboarding | Choosing a trade fills that word in from the trade, and the owner sets their own passkey before the shop exists. |
| Nav | `Team` and `Audit trail` appear only for people who hold `staff.manage` / `audit.view`. |

### Demo secrets

The sample shop ships with the owner on a **real PBKDF2 passkey** (`122sss`) and
everybody else on a legacy four-digit PIN, so both paths can be tried: the owner
signs in like any passkey, the rest verify once and the session says *legacy PIN*
until they pick a new one.

| Person | Role | Phone | Secret |
| --- | --- | --- | --- |
| Ssemakula Andrew | Owner | +256772123456 | `122sss` (passkey) |
| Namuli Patricia | Manager | +256782123456 | `1357` (legacy) |
| Okello Brian | Cashier | +256701123456 | `4321` (legacy) |
| Nakato Joan | Cashier | +256752123456 | `4321` (legacy) |
| Kato Abel | Stock clerk | +256701884566 | `5678` (legacy) |
| Were Sarah | Auditor | +256774200118 | `9012` (legacy) |

The owner changes theirs from **Team → Change my passkey** (never silently: the
current passkey has to be typed, so a phone left on the counter cannot be
re-keyed by whoever picks it up). Everybody else is re-keyed by an owner or
manager from **Team → Set passkey**. These are demo secrets and are replaced on
the first reset. **Onboarding no longer seeds `0000`** — the
owner types their own six-plus-character passkey in step 1, and the PIN
fallback in `createBusiness` exists only for older callers and the tests.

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
