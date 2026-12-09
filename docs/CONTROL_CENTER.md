# The private control console

`/control-center` is the platform owner's room. It governs every business on Hax
and belongs to none of them: separate route, separate database, separate
session, no merchant navigation and no merchant data.

Two assumptions it is built on:

1. **A merchant phone must never be able to reach it.** The route is obscure,
   `noindex`, unlinked, and behind a gate that is re-checked on every read and
   every write — not only in the layout.
2. **A maintenance window must never stop a till.** The console can pause the
   cloud; it cannot pause a shop's counter. See §6.

---

## 1. The door

| Layer | File | What it does |
| --- | --- | --- |
| Route | `app/control-center/page.tsx` | Renders nothing but `<ControlScreen />`. |
| Layout | `app/control-center/layout.tsx` | `metadata.robots = { index: false, follow: false, nocache: true }`, wrapped in `<ControlGate>`. |
| Gate | `components/control/control-gate.tsx` | Resolves the session, shows a sign-in panel listing real `platform_admins` identities, and provides `useControlSession()` (admin, `canOperate`, `signOut`). |
| Crawlers | `app/robots.ts` | `disallow: ["/control-center"]`. |
| Queries | `lib/control/repository.ts` | Every read calls `requireAdmin()`; every write calls `requireOperator()`. A moderator's session can read the platform and write none of it. |

`signInControlAdmin()` stores the admin id under `hax_control_admin`. It is
deliberately *not* a merchant session and not a token: this build has no server,
so the console runs against a seeded local store. In production the same function
is Supabase Auth → `fn_whoami_platform_admin()`, and a session that does not
resolve to an active `platform_admins` row never mounts the console.

Deployment as a private subdomain: point `console.<domain>` at this app with
`NEXT_PUBLIC_CONSOLE_ONLY=1`. The console never needs the merchant Dexie
database; `lib/control/db.ts` opens `hax_control`, not `hax_v1`.

---

## 2. Data model

Postgres — `supabase/migrations/0011_control_center.sql`:

| Object | Purpose |
| --- | --- |
| `platform_audit_logs` | Append-only admin actions: admin name + role, action, business, reason, `before`/`after` JSON. Trigger `platform_audit_immutable` refuses UPDATE and DELETE. |
| `translation_state` | `pending · approved · rejected`. |
| `translation_suggestions` | Crowdsourced regional strings with the shop, district and agent that proposed them. |
| `v_platform_overview` | The six executive numbers, computed once so no two screens disagree about MRR. |
| `v_platform_health` | Severity × app version, with open counts. |
| `v_platform_agents` | Signups, paid, trials and at-risk per field-agent code. |
| `fn_platform_tenants()` | The directory: business facts, owner phone, plan, SMS, last sync, stock/sales counts. **No customer names, phones or ebanja balances.** |
| `fn_admin_extend_trial / top_up_sms / record_renewal / suspend_business / reactivate_business / review_translation` | The six writes. Each verifies `platform_admins`, validates, and audits. |

Every function is `security definer` with `set search_path = public, pg_temp`
and an explicit `is_platform_admin()` / `is_platform_operator()` check inside its
own body; the tables have RLS and `anon` has no grant at all.

IndexedDB — `lib/control/db.ts`, database **`hax_control`** (v1), stores
`admins`, `tenants`, `health`, `translations`, `actions`, `config`. It is a
separate database on purpose: the console must never be able to read a shop's
sales, customers or ebanja book by accident.

Types: `types/control.ts`. Seed: `lib/control/seed.ts` (`CONTROL_SEED_VERSION`,
18 shops across 10 districts, 5 agent codes, 16 health rows, 12 translations).

---

## 3. The six tabs

| Tab | What it answers |
| --- | --- |
| **Overview** | Businesses, paid subscriptions, trials (+ expiring in 7 days), at-risk and suspended, MRR in UGX (annual ÷ 12, paid-only), open and critical errors. Below: "needs you today", health by app version, recent audited actions. |
| **Businesses** | Search by name, owner, phone or agent code; filter by status (incl. "at risk"), plan, district. Columns: business, district, owner, plan, status + expiry, SMS, last sync. |
| **Health** | Severity-filtered feed, filter by business, toggle resolved. Resolving is audited. The version table says whether a bug is ours or one phone's. |
| **Platform** | Maintenance window (with a three-line confirmation and a mandatory reason), custom notice + expected end, announcement banner, minimum app version, support phone. |
| **Agents** | Signups, paid shops, trials, at-risk, districts and MRR per `AGT-…` code, ranked by conversion, with self-service signups called out. |
| **Translations** | Pending suggestions with the current string beside the proposal, who proposed it and where, approve/reject with a review note. |

### The owner action drawer

Opened from a tenant row. Left half is diagnostics — plan, tier, district, owner
name and phone, agent, app version, last sync, stock items, sales count, staff,
SMS credits, trial/period end, arrears, join date, monthly value, suspension
reason. Right half is the five actions, all gated by `canOperate`:

* **Extend trial** — 7 / 14 / 30 only (the same three the SQL accepts).
* **Record a verified payment** — amount, method, transaction id. Mobile money
  without a transaction id is refused; the period comes from the shop's billing
  cycle, never from the amount typed.
* **Top up SMS** — 100 / 300 / 1 000 packs, capped at 100 000 per call.
* **Suspend** — reason mandatory, at least 8 characters; refusal until then.
* **Reactivate** — restores sync, new sales and SMS; nothing was ever deleted.

Every action writes an audit row with the operator's name, the reason typed and a
before/after snapshot, and the drawer then shows that tenant's audit trail.
`mirrorToMerchant()` copies the subscription fields (and the whole platform
config) into `hax_v1` **only when this browser also holds that shop**, which is
what makes the console demonstrable end-to-end.

---

## 4. RBAC

| Role | Reads | Writes |
| --- | --- | --- |
| `founder` | everything | everything |
| `support` | everything | trial, SMS, renewal, suspend/reactivate, resolve, review |
| `moderator` | everything | **nothing** — the UI hides the actions and the repository throws `NotPlatformOperatorError` |

The badge in the header is a courtesy; `requireOperator()` is the rule.

---

## 5. Translation

225 `control.*` keys in English and Luganda, plus the three `bizcat.*` labels the
console needed. The console renders in the shop app's active language — a Ugandan
founder reads her own platform in Luganda if she wants to.

---

## 6. Maintenance, reconciled

Prompt 1 shipped a stricter rule: maintenance blocked every non-cash write and
left an all-cash "emergency till". That contradicts the console spec's second
deployment tip — *maintenance must never block offline POS*. The stricter rule is
the one that loses, because it charges a business for a platform-side operation.

The shipped rule:

| Path | During maintenance |
| --- | --- |
| Sale paid with cash | works, queues |
| Sale on ebanja/kwewola credit | works, queues |
| Stock moves, expenses, shifts, settings | work, queue |
| MTN MoMo / Airtel collection | **paused** — needs the server to confirm the money moved |
| Escrow order | **paused** |
| Cloud sync, new-device activation | **paused** |
| The queue drain | continues (a sale that already happened is real money) |

Code: `evaluateAccess()` returns `state: "maintenance"`, `canWrite: true`,
`canUseMoneyRails: false`. `assertCanWrite(kind, { rails })` refuses only the
`rails: true` writes. `completeSale()` derives `rails` from the tenders. The POS
disables the two mobile-money rows with a translated "Paused", and
`MaintenanceBanner` replaces the old full-screen `MaintenanceScreen`.

---

## 7. Verification

```
npx tsx scripts/check-control.ts     # 60 assertions across SQL, the door, the work
npx tsx --test tests/control.test.ts # 14 rules: MRR, seed, search, gate, audit, caps
npm run check:all                    # i18n · ui · tenancy · db · seed … · platform · control
```

`check-control` is in `check:all`, and `db:init` applies `0011` after `0010`.
What it proves, in its own words:

* every admin RPC verifies `platform_admins` inside its body;
* the tenant directory returns no customer identity and no ebanja balance;
* the console keeps its own database and never imports the merchant one, except
  the single documented mirror;
* an anonymous caller, a signed-out caller and a moderator all fail the same way;
* a suspension without a reason and a MoMo renewal without a transaction id are
  both refused;
* every key the console asks for exists in English and Luganda.
