# Localization

Ten Ugandan languages, one engine, no duplicated screens.

Last verified: `npx tsx scripts/check-i18n.ts` → **120 assertions, 0 failures**
(10 languages · 802 English keys · 2 complete · 8 awaiting review).

---

The onboarding wizard, business switcher, plan card and settings editors are
translated too: every `ob.*`, `biz.*`, `plan.*`, `role.*Desc`, `bizcat.*` and
`preset.*` key exists in English and Luganda, so a signup in Luganda is Luganda
from the first field to the receipt it prints.

## 0. The one rule: a language you can pick is a language every panel speaks

Per-key fallback is a safety net, not a product behaviour. If a shop picks
Lusoga and half the screens stay in English, the picker has lied to them — and
the person least able to work around an English interface is exactly the person
who chose their own language.

So selection is gated on completeness:

* `LANGUAGES[i].status === "complete"` ⇔ the pack has every reference key.
  `isAdoptable()` is the single predicate the app uses.
* A complete pack switches immediately.
* A draft pack is still **listed** — speakers should see their language coming —
  but tapping it opens a card with the exact numbers ("Lusoga is 7% translated ·
  745 of 802 phrases still need a translator") and does not switch. The card also
  copies `npx tsx scripts/check-i18n.ts --todo xog`, which is the list a
  translator works from.
* A device that stored a draft code before the gate existed boots in English and
  rewrites its cookie, so the badge can never disagree with the screen.
* The route the pack takes to "complete" is the only route to being selectable:
  `locales/<code>.json` + `keys:` in the registry, both checked by
  `check-i18n.ts`.

Today that means English and Luganda are selectable, and the other eight are
visible with live progress. Adding a language is a data change, not a code
change: fill the JSON, flip `status`, run the check.

## 1. What ships

| Code | Language | Native | Region | Keys | Coverage | Status | Speech |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `en` | English | English | national | 802 | 100% | complete | `en-UG` |
| `lg` | Luganda | Luganda | central | 802 | 100% | complete | — |
| `sw` | Kiswahili | Kiswahili | national | 93 | 11% | draft | `sw-KE` |
| `xog` | Lusoga | Lusoga | eastern | 58 | 7% | draft | — |
| `nyn` | Runyankore | Runyankore | western | 53 | 6% | draft | — |
| `cgg` | Rukiga | Rukiga | western | 53 | 6% | draft | — |
| `ttj` | Rutooro | Rutooro | western | 53 | 6% | draft | — |
| `ach` | Luo | Acholi | northern | 23 | 2% | starter | — |
| `lgg` | Lugbara | Lugbara | West Nile | 17 | 2% | starter | — |
| `kdi` | Ŋakarimojong | Ŋakarimojong | Karamoja | 17 | 2% | starter | — |

Every screen renders completely in all ten: a key a pack has not translated
falls back to **English per key**, never to a key name and never to a blank.

---

## 2. Architecture

```
locales/languages.ts      registry — code, native name, region, Intl tag,
                          speech tag (or null), status, key count
locales/<code>.json       flat key → string pack, one file per language
lib/i18n/dictionaries.ts  on-demand import() + localStorage cache + coverage
lib/i18n/index.ts         translate(key, vars, pack): pack → en → key
lib/i18n/provider.tsx     useI18n() → { locale, language, t, speechLocale,
                                          coverage, setLocale, … }
lib/i18n/labels.ts        useLabels() → payment / expense / movement / role
lib/db/prefs.ts           persistence in IndexedDB + outbox
components/shell/language-picker.tsx   the only language UI in the app
```

**Adding a language is two files and zero component edits:** an entry in the
registry and `locales/<code>.json`. Navigation, buttons, checkout, receipts,
SMS reminders and the `*284#` bot already read keys.

### Loading and caching

Only the chosen pack is fetched — `import()` gives one chunk per language — and
the result is cached under `hax_pack:<code>` (v1) in `localStorage`, so the
second launch paints instantly and an offline launch keeps the last pack. A pack
that is already cached is used synchronously at boot; a cold start swaps the
optimistic English render for the real pack without a layout shift.

### Persistence (three places, on purpose)

| Where | Key | Why |
| --- | --- | --- |
| Cookie | `hax_locale` | readable before the first paint / by a future server surface |
| `localStorage` | `hax_locale` | instant, offline, no IndexedDB open needed |
| IndexedDB | `businesses.settings.locale`, `users_roles.locale` | travels with the business across devices via the outbox |

Resolution order at boot: cookie → `localStorage` → IndexedDB → `initialLocale`.

---

## 3. The picker

`components/shell/language-picker.tsx` replaced the two-way EN | LG toggle in
the header, the sidebar and Settings. One component, three call sites.

- search by English name, native name or region ("Lugbara", "Acholi", "west nile")
- grouped by region — Central, Eastern, Western, Northern, West Nile, Karamoja,
  National — with the region heading itself translated
- each row shows the local name, the English name, and its real coverage badge
  (`100%`, `16% — draft`, `3% — starter`), so nobody thinks Lugbara is finished
- a footer line explains the fallback rule in the reader's language
- selecting is optimistic: the UI changes immediately, the pack catches up

---

## 3b. The choice is the thing the app uses

A picker that says "Luganda" while the screens say "Today" is worse than no
picker, so the switch is wired through everything a reader can see:

| Surface | Follows the choice |
| --- | --- |
| every `t()` label, button, tab, badge, toast, `aria-label` | dictionary |
| dates, times, "06 Dec", "14:32" | `useFormat()` → `Intl` in the language's locale |
| "just now / 12m ago / Today / Yesterday" | `time.*` keys + the hook |
| permission refusals | `deny.*` keys (`denialKey()`), never an English sentence |
| receipts (printed and copied) | `receipt.*` + the active locale for the date line |
| ebanja SMS reminders | `reminder.*`, opens in the shop's language |
| the WhatsApp escrow message to the buyer | `escrow.msg*` |
| the offline page served by the service worker | same packs, read straight from storage |
| speech recognition | the language's BCP-47 tag, or an explicit "type instead" |
| the document itself | `<html lang>` is set on every change |

The switch is also honest about failure. If a pack has never been downloaded and
the network is gone, the app **rolls back** to the language it was using and the
picker says so (`lang.loadFailed`) — it never leaves a Luganda badge on an
English screen. When the pack loads it is written to the cookie, to
`localStorage` and to IndexedDB (business + staff row, through the outbox) in the
same action, and a second tab picks the change up from the `storage` event.
On boot the cached pack is applied in a layout effect, before the browser
paints, so a Luganda shop does not flash English on every reload.

`scripts/check-i18n.ts` guards the promise: a component that formats a date
without a locale, a denial message that is not a key, a provider that stops
writing one of the three stores, or an offline page that stops using the packs
all fail the build.

---

## 4. What moved out of components

| Was hardcoded | Now | Read through |
| --- | --- | --- |
| `PAYMENT_META[m].label / .short / .rail` | `pay.{cash,mtn,airtel,credit,escrow}` + `…Short` + `…Rail` | `useLabels().payment/paymentShort/rail` |
| `EXPENSE_LABELS` (10 categories) | `cat.*` | `useLabels().expense` |
| `STOCK_MOVEMENT_LABELS` (9 types) | `move.*` | `useLabels().movement` |
| role names in menu/badges/settings | `role.*` | `useLabels().role` |
| `receiptText()` English labels | `receipt.*` | `receiptText({ …, t })` |
| `buildReminderMessage()` en/lg sentences | `reminder.*`, any locale, any pack | `buildReminderMessage({ …, pack })` |
| 19 toast strings | `err.*`, `sync.*`, `demo.*` | `t()` |
| two `aria-label`s | `common.delete`, `sync.forceOffline` | `t()` |

`PAYMENT_META` now carries only a colour tone: the words, the short code and the
rail name all come from the dictionary, so a receipt cannot print an English word to a
Swahili speaker.

### Terminology: Ebanja, Kwewola — and no Kukopa

One debt concept, two words, ten packs:

| Concept | English | Luganda | Where |
| --- | --- | --- | --- |
| A customer's debt / balance / unpaid bill | **Ebanja** | **Ebbanja** | `ledgers.ebanja`, `led.debtors`, `receipt.ebanjaBal`, `reminder.balance`, `pay.credit` |
| Taking goods on credit, borrowing | **Kwewola / Credit** | **Okwewola** | `pos.tenderCredit`, `pos.creditHint`, `pay.creditShort` falls back to *Ebanja* because the rail *is* the debt |

The retired spelling "Kukopa" is rejected by `check-i18n` in **every** dictionary
value and key. Internal identifiers are exempt and must stay as they are —
`match_kind = 'kukopa'`, `fn_apply_kukopa_payment()`, `v_kukopa_debtors`, the
`'kukopa'` ledger kind, the `KukopaTab`/`KukopaDialog` components and the
`kukopa-tab.tsx` file — because they name rows that already exist in Postgres and
in offline databases. A pack translates the *concept* ("debt", "on credit"), not
the Luganda word: draft packs use their own cognates (*ebbanja*, *abanabbanja*)
and are re-reviewed by a native speaker before they are offered as a switch.

### Receipts and reminders

`receiptText()` takes an optional translator; the receipt dialog passes the
active `t`, so a receipt is printed in the reader's language — customer name
label, discount, VAT, total, change, ebanja balance, EFRIS doc, escrow block,
footer. Scripts and CSV exports get English by default.

`buildReminderMessage()` lost its `"en" | "lg"` union: it takes any
`LocaleCode` plus the pack, and composes the SMS from six `reminder.*` lines.
`REMINDER_LANGUAGES` lists the packs whose SMS copy is reviewed enough to send
(English, Luganda, Swahili); the dialog downloads the chosen pack on demand.

### Voice

`useI18n().speechLocale` is the BCP-47 tag the device should listen in:
`en-UG` for English, `sw-KE` for Kiswahili, `null` for the eight languages with
no speech engine. When it is null the mic card says so —
"no dictation for Lugbara on this device — type the order" — instead of
listening in the wrong language. The typed path always works, and
`parseVoiceOrder` now understands counting words in Luganda, Lusoga,
Runyankore, Rutooro, Swahili and Acholi.

---

## 5. Files

**New**

- `locales/languages.ts` — the registry
- `locales/{sw,xog,nyn,cgg,ttj,ach,lgg,kdi}.json` — eight regional packs
- `lib/i18n/dictionaries.ts` — lazy pack store, cache, coverage maths
- `lib/i18n/labels.ts` — the domain-vocabulary hook
- `lib/db/prefs.ts` — locale read/write in IndexedDB (+ outbox ops)
- `components/shell/language-picker.tsx`
- `scripts/check-i18n.ts`
- `docs/LOCALIZATION.md` (this file)

**Replaced**

- `locales/en.json`, `locales/lg.json` — the old `lib/i18n/en.ts` / `lg.ts`
  dictionaries, now data rather than code, plus ~90 new keys for payments,
  receipts, reminders, categories, voice and errors
- `lib/i18n/index.ts`, `lib/i18n/provider.tsx` — rewritten around packs
- `components/shell/app-header.tsx`, `side-nav.tsx`, `features/settings/settings-screen.tsx`
  — use the picker
- `lib/domain.ts` — key maps instead of English strings
- `lib/pos/receipt.ts`, `lib/ledgers/reminder.ts`, `lib/pos/parse-voice.ts`
- `types/domain.ts`, `lib/db/seed/build.ts` — `locale` on staff and business
- receipt / checkout / escrow / expenses / ebanja / shift / MoMo / purchase-order
  / reminder / USSD / shared-chip components — read keys instead of constants

**Deleted**

- `components/shell/language-switcher.tsx` (the toggle)
- `lib/i18n/en.ts`, `lib/i18n/lg.ts`

---

## 6. Left hardcoded on purpose

| Text | Where | Why |
| --- | --- | --- |
| `MTN`, `Airtel`, `Escrow`, `Risiti`, `Hax`, `EFRIS`, `TIN`, `URA` | brand/scheme names | proper nouns; kept identical in every pack (`BRANDS`) |
| Product names, customer names, staff names | seed data | user content, not UI |
| `Boda — Kato (Wandegeya stage)`, `Nakato Sarah`, `Paid at the shop` | input placeholders | examples in a Ugandan voice; they show *what to type*, not a label |
| Sample MoMo SMS (`Y'ello. You have received UGX…`) | the reconciler's paste box | it is a transcript of the telco's message, which is English by nature |
| `UGX`, phone formats, all dates | `lib/format.ts` | currency and number rules are not language rules |
| `*284#` prompts | `lib/growth/ussd.ts` | USSD copy is reviewed and provisioned by the telco screen-by-screen |

Everything else the user reads in the shell, the five tabs, checkout, receipts,
the debtor book and the reminder SMS comes from a key.

---

## 7. Verify

```bash
npx tsc --noEmit                 # typing is still enforced against en.json
npx tsx scripts/check-i18n.ts    # 120 assertions + the coverage table
npx tsx scripts/check-i18n.ts --todo ach --write   # next keys for a translator
```

`check-i18n.ts` fails the build on: a registry/file/loader disagreement, an
invented key, an empty string, a lost `{placeholder}`, a `t()` call for a key
that does not exist, a dead key, English copy left inside `receipt.ts`,
`reminder.ts` or `domain.ts`, or a coverage badge that lies.
