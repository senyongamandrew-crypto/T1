# Terminology — Ebanja, Kwewola, and the retired word

Hax used to say **Kukopa** for two different things. Ugandan traders say two
different words, so the interface now does too:

| English | Luganda | Means | Where it appears |
| --- | --- | --- | --- |
| **Ebanja** | *Ebbanja* | a customer's debt, credit balance, unpaid bill | debtors list, receipt balance line, reminder SMS, dashboard alert, repayment dialogs, ledger tab |
| **Kwewola / Credit** | *Okwewola* | the act of handing goods over on credit | checkout tender chip (`Kwewola`), credit details panel, growth/capital copy |

The retired word never appears in a dictionary value, a pack key, a toast, a
receipt, a reminder or any other screen. `npm run check:all` enforces it
(`scripts/check-i18n.ts` → *Terminology*).

## What changed

### Keys renamed (8)

| Old key | New key |
| --- | --- |
| `dash.kukopaIssued` | `dash.creditIssued` |
| `dash.logKukopa` | `dash.logEbanja` |
| `dash.kukopaTitle` | `dash.ebanjaTitle` |
| `dash.kukopaHint` | `dash.ebanjaHint` |
| `dash.kukopaSaved` | `dash.ebanjaSaved` |
| `led.matchKukopa` | `led.matchEbanja` |
| `ledgers.kukopa` | `ledgers.ebanja` |
| `receipt.kukopaBal` | `receipt.ebanjaBal` |

One key added: `pos.tenderCredit` — the checkout tender chip for credit now reads
**Kwewola** (the action) while the rail label `pay.credit` stays **Ebanja
(credit)** (the debt it creates).

### English and Luganda

| Key | Before (en) | After (en) | Before (lg) | After (lg) |
| --- | --- | --- | --- | --- |
| `dash.creditIssued` | Kukopa issued | Credit given (Kwewola) | Kukopa Okuweereddwa | Okwewola (ebbanja) |
| `dash.logEbanja` | Log kukopa payment | Log ebanja payment | Wandiika Okusasula Kukopa | Wandiika okusasula ebbanja |
| `dash.ebanjaTitle` | Log a kukopa payment | Log an ebanja payment | Wandiika okusasula Kukopa | Wandiika okusasula ebbanja |
| `dash.ebanjaHint` | Money a customer has paid back against their credit. | *(unchanged)* | Ensimbi omukasitoma z"akusasudde ku kukopa kwe. | Ensimbi omukasitoma z'asasudde ku bbanja lye. |
| `dash.ebanjaSaved` | Repayment logged · new balance {amount} | *(unchanged)* | Okusasula kuwandiikiddwa · ekisigadde {amount} | *(unchanged)* |
| `dash.alertCredit` | {count} kukopa debtors past due | {count} ebanja debtors past due | …basinga ekiseera ky"okusasula | …bassuse ekiseera ky'okusasula |
| `nav.ledgers.desc` | Kukopa, cash, expenses | Ebanja, cash, expenses | Kukopa, ssente, ebisale | Ebbanja, ssente, ebisale |
| `pos.creditDetails` | Kukopa details | Ebanja details | Ebikwata ku kukopa | Ebikwata ku bbanja |
| `pos.creditHint` | A name and a Ugandan number are required… | Selling on credit (kwewola) needs a name and a Ugandan number… | Erinnya ne namba ya Uganda byetaagisa… | Okwewola kwetaaga amannya n'ennyingo ya Uganda… |
| `led.debtors` | Kukopa debtors | Ebanja debtors | Ababanja ba kukopa | Ababanja (ebbanja) |
| `led.noDebtorsHint` | Every kukopa account is settled. | Every ebanja account is settled. | Akaunti zonna za kukopa zisasuddwa. | Akaunti zonna z'ebbanja zisasuddwa. |
| `led.reminderTitle` | Kukopa reminder | Ebanja reminder | Ekirabirizi kya kukopa | Ekirabirizi ky'ebbanja |
| `led.repayDesc` | Cash or mobile money against this kukopa balance. | …this ebanja balance. | …ku mabanja ga kukopa. | …ku bbanja lino. |
| `led.matchEbanja` | Kukopa debt | Ebanja debt | Amabanja ga kukopa | Ebbanja |
| `ledgers.ebanja` | Kukopa | Ebanja | Kukopa | Ebbanja |
| `growth.repayment` | Kukopa repayment | Ebanja repayment | Okusasula amabanja | Okusasula ebbanja |
| `growth.stepRepayment` | Collect overdue kukopa… | Collect overdue ebanja… | …ebintu by'okukopa… | …ebintu by'okwewola… |
| `pay.credit` | Kukopa (credit) | Ebanja (credit) | Kukopa (ebbanja) | Okwewola (ebbanja) |
| `pay.creditShort` | Kukopa | Ebanja | Kukopa | Ebbanja |
| `receipt.ebanjaBal` | Kukopa (balance) | Ebanja (balance) | Kukopa (ekisigadde) | Ebbanja (ekisigadde) |
| `reminder.balance` | Your kukopa balance is {amount}. | Your ebanja balance is {amount}. | Ekisigadde ku kukopa kyo kye {amount}. | Ebbanja lyo kye {amount}. |
| `reminder.thanks` | …clearing your kukopa balance. | …clearing your ebanja balance. | …wasasula amabanja go. | …wasasula ebbanja lyo. |
| `growth.subtitle`, `growth.tabCapital`, `growth.scoreTitle`, `growth.offerInterest`, `growth.offerProtect`, `growth.bandGoodHint` | credit-worthiness | *(unchanged in meaning)* | Obwesige bw'okukopa | Obwesige bw'okwewola |
| `err.clipboard` | copy failed | *(unchanged)* | Okukopa kulemye — "to copy" in Luganda, unrelated to credit | Tetusobodde kukuteeka ku clipboard… |
| `pos.tenderCredit` | *(new)* | Kwewola | *(new)* | Kwewola |

### Draft packs

Swahili, Lusoga, Runyankore, Rukiga and Rutooro were re-pointed to the renamed
keys and now use their own words for the debt — Swahili *deni (mikopo)*, the
Bantu cognate *ebbanja* in Lusoga / Runyankore / Rukiga / Rutooro. They stay
`draft` and are gated behind the completeness rule: no shop can select them until
a native speaker signs the pack off.

## What was deliberately **not** renamed

These names already exist in shipped Postgres databases and in shoppers' offline
IndexedDB stores. Renaming them would orphan real balances, so they keep the
historical spelling:

- `match_kind = 'kukopa'` (check constraint + `momo_parsed_messages` rows)
- `public.fn_apply_kukopa_payment(...)`, `public.v_kukopa_debtors`
- `{ kind: "kukopa" }` in the client ledger and `lib/db/ledgers.ts`
  (`applyToKukopa`), `MatchKind = "sale" | "kukopa" | "personal"`
- the `/ledgers` tab id and `useState("kukopa")`, the `KukopaTab` / `KukopaDialog`
  components and the `kukopa-tab.tsx` / `kukopa-dialog.tsx` file names
- the USSD/WhatsApp intent keyword list, which still matches "kukopa" **in
  addition to** "ebanja" and "kwewola" — customers who say the old word are still
  understood

## Files updated

`locales/en.json`, `locales/lg.json`, `locales/sw.json`, `locales/xog.json`,
`locales/nyn.json`, `locales/cgg.json`, `locales/ttj.json`,
`locales/languages.ts`;
`app/layout.tsx`, `app/manifest.ts`;
`features/dashboard/{cashflow-cards,quick-actions,kukopa-dialog}.tsx`,
`features/ledgers/{momo-tab,ledgers-screen,repayment-dialog,use-ledgers-data}.tsx`,
`features/pos/{checkout-dialog,receipt-dialog}.tsx`;
`lib/domain.ts`, `lib/analytics.ts`, `lib/shifts.ts`, `lib/pos/receipt.ts`,
`lib/db/{ledgers,mutations,pos,seed/build}.ts`,
`lib/ledgers/{debtors,match-momo,reminder}.ts`, `lib/growth/ussd.ts`,
`types/domain.ts`;
`scripts/{check-i18n,check-ledgers,check-pos,check-dashboard,check-seed,check-shifts}.ts`;
`supabase/migrations/{0001_init,0002_rls,0006_ledgers}.sql`, `supabase/seed.sql`;
`README.md`, `docs/{SCHEMA,ARCHITECTURE,LOCALIZATION,TERMINOLOGY}.md`,
`features/{dashboard,ledgers,pos,growth}/README.md`.

---

# The bench and the float — new words, and why

Categories stopped being seven presets, and that brought a handful of words a
Ugandan shopkeeper already knows but the app did not yet say. The rule from the
rest of this document still holds: **the interface uses the word the trader uses**,
and Luganda is not a literal translation of the English.

| English | Luganda | Means | Why this word |
| --- | --- | --- | --- |
| **Category** | *Ekika ky'edduuka* | what kind of shop this is (salon, pharmacy, kiosk) | *ekika* is the ordinary word for a kind; *edduuka* keeps it about the shop, not about stock |
| **Module** | *Ekitundu* | a panel the shop runs (expiry, grading, tickets) | "module" is software language; *ekitundu* is a part of a thing |
| **Business shape** | *Ekifaananyi ky'edduuka* | the category + modules together | *ekifaananyi* = the form something takes; the card is where you reshape the shop |
| **Bench** | *Ekkumbi* | where jobs are held (repairs, braids) | *ekkumbi* is the work table a carpenter or tailor actually has |
| **Ticket** | *Tikiti* | one customer's job, with its stage and deposit | borrowed and universal at repair counters; nothing is gained by inventing a word |
| **Stage** | *Omutendera* | queued, in progress, waiting parts, ready, collected | *omutendera* = a rung, which is exactly how the bench reads |
| **Float** | *Fuuluti* | the agent's working money at the start of a shift | agents say "float"/"fuuluti" aloud; the screen title uses it so the label under it can say *Ssente z'okutandika* (opening money) without repeating itself |
| **Commission** | *Empeera* | what the network pays the agent | *empeera* is payment for work done, which is what a commission is |
| **Withdrawal** | *Ssente ezitwaliddwa* | cash the agent sends on to the owner | described by what happened to the money, not by the banking verb |
| **Variance** | *Ekyawufu* | counted minus expected, signed | a short shift says *Kibulako*, an overage says *Kisukkiridde*; neither is softened |
| **Deposit** | *Okusasula akasooka* | money promised up front on a job | *recorded*, never taken — it appears on the ticket, the money appears at the till |

Two naming decisions worth keeping:

- **"Operations", not "Services".** A float shift is not a service sold to a
  customer; it is work the shop does on itself. *Emirimu* (work/jobs) covers both
  the bench and the float, which is why the nav entry is one destination.
- **Errors are namespaced apart from labels.** `ticket.phone` is the field label,
  `ticket.error.phone` is what the field says when it is wrong. Merging them
  produced a toast reading "Phone" the first time a number failed validation.
