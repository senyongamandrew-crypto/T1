# CRM & Marketing — the QR menu, the welcome reward and the blast

The one part of Hax that a **customer** touches. Everything else is the shop's own
book-keeping; this module puts a code on a table, collects a name and a number,
hands back a reward, and later sends a message that brings the person back.

It is also the only part that needs the internet, which is why it is the only part
sold as an add-on — and why it is fenced off from the till so carefully.

---

## 1. The gate: plan, then role, then a switch

Three independent reasons keep the module shut, checked in this order by
`marketingAccess` (`lib/marketing/gate.ts`), and again by every write in
`lib/db/marketing.ts`:

| Gate | Refuses | Where |
| --- | --- | --- |
| **Plan** | Starter. `MARKETING_PLANS = ["growth", "pro"]` | `marketingAccess`, `publicClaimOpen` |
| **Role** | everyone except owner and manager — `marketing.manage` | nav, `RequirePermission`, `assertMarketing` |
| **Switch** | `businessSettings.marketing.enabled === false` | settings tab |

The screen draws a **different card for each refusal**, because they are different
problems: a plan gate offers `/pay` and says, in words, that the till, stock,
ledgers and shift are untouched; the switch says nothing was deleted. A cashier
who types `/marketing` gets a permission denial, and still gets the *Redeem
reward* button at the till, because spending a code is a selling act — not a
marketing one.

**Nothing in the module writes a sale, a stock row, a payment or a ledger entry.**
`marketing.manage` is a new permission in the `marketing` group; owner and manager
hold it, and the RBAC checker (`scripts/check-rbac.ts`) still asserts that the
owner holds every permission and that the auditor holds no write.

## 2. The public page: `/m?b=<slug>&s=<station>`

* **No auth, no session, no app chrome.** `app/m/page.tsx` is outside the `(app)`
  group and behind no `RequirePermission`.
* **A query string, not `/m/<slug>`.** The app is exported as static files onto
  GitHub Pages: a path segment per shop would need an HTML file per shop at build
  time, and shops are created long after the build. One page reads `?b=`, which
  also keeps the QR short — a shorter code scans faster on a cheap camera.
* **`s` is the station** (`table-1`, `chair-3`, `counter`), so the page can greet
  the customer with "You are at Table 3" and the shop can see where a scan came
  from. `recordScan` increments `qr_stations.scan_count` — no customer data, no
  auth.
* **The page reads one row.** `public_menus.payload` is a version-1 snapshot with
  names, descriptions, prices, photos, category names, availability and the
  station list. One read, no joins, no N+1 — which is what makes it open quickly
  on 3G.
* **Where the row comes from.** In this local-first build the public page reads
  the snapshot out of IndexedDB, so a scan on the *shop's own* browser shows the
  shop's own published menu (which is exactly what the demo does). A hosted
  deployment serves the same payload from a read-only endpoint; the payload shape
  is the contract, and `buildMenuPayload` is the only thing that produces it.

## 3. Publishing: why a price change reaches the phone

`publishMenu` rebuilds the snapshot from the catalogue **and the shelf**:

* `show_on_qr_menu === false` hides a line; absent means visible.
* `track_stock` items with nothing on the shelf publish as **Out of stock**, so the
  page cannot be argued with at the counter.
* The price published is the branch's sell price at the moment of publishing.

If `marketing.auto_publish` is on, a price or availability change republishes the
menu (silently, and never failing the till's write if the module is off). The
published row is keyed `menu_<business_id>`, so republishing overwrites rather
than accumulating.

## 4. The lead gate

The welcome card asks for four things and **requires two**:

| Field | Rule |
| --- | --- |
| Full name | required, 2–60 characters, whitespace squashed |
| Mobile | required; `07X…`, `03X…`, `+256…`, `256…` all accepted; normalised to `+256XXXXXXXXX` |
| Email | optional; validated only if typed |
| Birthday | optional; **day and month only**, stored `MM-DD` (29 February allowed, 30 February not) |
| Consent | an **unticked** checkbox. Nothing is pre-ticked, and a tick is the only way a number enters an audience |

`normalisePhone` (already in `lib/format.ts`, used by the ledgers and the till) is
reused; `isUgandanMobile` adds the prefix rule — a landline or a typo is refused
**at the form**, not discovered at send time when the credit is already spent.

Two doors, no wall: **Claim reward & view menu** (primary, sky blue) and
**Skip & just view menu** (a text link). The second one is not a dark pattern
reversal: the menu is genuinely behind nothing.

### One phone, one welcome reward

The dedupe key is the **normalised number** on the customer row, not a cookie:

1. first scan → new `Customer` (`source: QR_SCAN`), a reward (`ACTIVE`), a
   confirmation SMS;
2. same number again → the **same** customer and, if the code is still live, the
   same code back (a returning visitor is not punished for losing the tab);
3. same number after the code was spent or expired → **"already claimed"**, and no
   second code. Ever.

A claim writes **no `audit_logs` row**: the person claiming is a customer, and the
audit trail records what people with authority did. The claim is fully recorded by
the customer row and the reward row (issue time, station, expiry).

## 5. The code

* Six alphanumeric characters, prefixed: `HAX-4K9`.
* Alphabet `23456789ABCDEFGHJKMNPQRSTUVWXYZ` — no `0/O`, no `1/I/L`, because the
  code is read off a cracked screen across a counter.
* Stored as `HAX4K9`; `normaliseRewardCode` accepts `hax-4k9`, `HAX 4K9`, `HAX4K9`.
* Expiry is computed **at issue** (`rewardExpiry`) from `reward_expiry_days`
  (1–60, default 7), so a phone with the wrong clock cannot resurrect a dead code.
* The confirmation SMS is transactional, so quiet hours do not hold it back:
  *"Hi Amina, welcome to Sample Shop! Show code HAX-4K9 for a free 500ml soda…
  Expires 13 Dec. Reply STOP to opt out."* — rendered through the shop's sender ID.

The code is also shown **on screen**, big, because a customer without network
coverage can still read it to the cashier.

## 6. Redemption at the till

`Redeem reward` sits beside the cart, inside an open shift, and only when the plan
carries the module. `redeemReward` re-reads the row **inside a transaction**, so
two tills cannot both win, and refuses:

* a code that is not this shop's,
* a code already `REDEEMED`,
* a code whose `expires_at` has passed — even if no sweep has touched it.

A successful redemption writes `status: REDEEMED`, `redeemed_at`, `redeemed_by`
(the operator), `shift_id` (the drawer), `redeemed_by_name`, bumps the customer's
`visit_count` and re-derives their tags, and writes an `audit_logs` row with
action `reward_redeemed`.

## 7. The directory

One list, three sources: QR leads (`QR_SCAN`), credit customers pulled from the
till (`TILL_CREDIT`) and anything typed in (`MANUAL_ENTRY`). Tags are derived, not
typed: `First-Timer` (≤1 visit), `Regular` (≥3), `VIP` (≥8), `Credit Customer`
(a credit source or a non-zero credit balance).

Consent is visible and reversible by the owner: **Stop messaging** sets
`sms_opt_in = false` and `opt_out_at`, which excludes the customer from **every**
audience; **Resume** clears `opt_out_at` with the counter conversation as the
record.

## 8. Campaigns

### Audiences

| Key | Who |
| --- | --- |
| `all_opted_in` | `sms_opt_in && !opt_out_at` |
| `first_time` | `visit_count <= 1` |
| `regulars` | `visit_count >= 3` (Regulars & VIPs) |
| `inactive_14` | no activity for 14 days |
| `inactive_30` | no activity for 30 days |
| `birthday_today` | `dob_month_day` matches today |
| `birthday_week` | `dob_month_day` falls in the next seven days, wrapping the new year |

Opt-out is not a segment: it is checked **first**, so a customer who texted STOP is
out of the birthday blast too.

### The arithmetic

* GSM-7: **160** characters, or **153 per part** once split.
* A single character outside GSM-7 (an em dash, `ŋ`, an emoji) switches the whole
  message to UCS-2: **70 / 67**.
* Cost = segments × recipients, in credits; one credit is one segment.
* The wallet is `businessSettings.marketing.sms_credits_balance`; a Growth or Pro
  shop starts with its tier's allowance (`TIER_SMS_CREDITS`).

The builder shows recipient count, segments, credits and the balance from the
**same functions the send runs** (`audienceMembers`, `segmentsOf`,
`campaignCost`), so the figure on screen is the figure charged.

### Guardrails, in order

1. **Nobody to send to** → `BLOCKED` ("Nobody in this audience is opted in.").
2. **Quiet hours** (default 21:00 → 07:00, wrapping midnight) → `SCHEDULED`, with
   the suggested morning time; `force` overrides for an owner who insists.
3. **Wallet short** → `BLOCKED` with the shortfall and the top-up beside it. The
   top-up is a **placeholder**: MoMo collection is not wired in this build, so the
   dialog says so and records the purchase against the wallet rather than charging
   a phone.

A blocked campaign keeps its `blocked_reason` on the row, so "why did nothing go
out?" is answerable after the fact.

### The send

One `SmsMessage` per handset (`QUEUED / SENT / FAILED / SKIPPED`) with the provider
reference or the error, so "did Kato get it?" is a row and not a number in a
report. The body is rendered through `renderTemplate` (`[Name]`, `[Business]`,
`[Offer]`, `[Date]`), then `withStopInstruction` appends *Reply STOP to opt out.*
once — never twice.

### Providers

`lib/marketing/sms-provider.ts` is the seam. `demo` is the default in this build:
it refuses a number that is not a Ugandan mobile and returns a receipt-shaped
reference, but sends nothing. `africas_talking`, `egosms` and `twilio` are declared
with their endpoint and body shape and return a clear *"not configured on this
device"* rather than pretending. Swapping one in is a key and an adapter, not a
rewrite of the guardrails.

### Opt-out

* `STOP`, `STOPALL`, `UNSUBSCRIBE`, `CANCEL`, `END`, `QUIT` are recognised by
  `isStopKeyword`.
* `optOutByPhone(business_id, phone)` is the webhook's entry point;
  `optOutCustomer` is the owner's manual switch. Both set the same two columns.
* Every audience reads those columns, so an opt-out is retroactive across the whole
  module — including a campaign already saved as a draft.

## 9. Where things live

| File | What |
| --- | --- |
| `lib/marketing/gate.ts` | plan/role/switch gate, settings defaults, slug |
| `lib/marketing/lead.ts` | phone validation + normalisation, birthday, tags |
| `lib/marketing/rewards.ts` | code alphabet, generation, expiry, usability |
| `lib/marketing/sms.ts` | segments, audiences, templates, quiet hours, STOP |
| `lib/marketing/menu.ts` | the snapshot builder and the public URL |
| `lib/marketing/stations.ts` | station codes and kinds |
| `lib/marketing/sms-provider.ts` | the provider seam |
| `lib/db/marketing.ts` | the write path: publish, claim, redeem, send, opt-out |
| `features/marketing/*` | the screens (QR, customers, campaigns, settings, public) |
| `features/pos/redeem-reward.tsx` | the till's half |
| `scripts/check-crm.ts` | the static contract |
| `tests/crm.test.ts` | the behaviour, on a fake IndexedDB |

## 10. What it does not do (yet)

* **No remote transports.** Every adapter other than `demo` is declared, not
  configured; there is no API key store in this build.
* **No server-side dedupe.** The phone rule is enforced on the device that has the
  customer row. A hosted deployment enforces the same rule with a unique index on
  `(business_id, phone_normalized)`.
* **No photo upload for menu items.** `products.menu_photo_url` is honoured by the
  public page; the picker is the next piece of work.
* **No growth analytics.** Scans, claims, redemptions and sends are recorded; a
  cohort report is not built.
