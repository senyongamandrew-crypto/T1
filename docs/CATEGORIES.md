# Categories, modules and the bench

Hax started as seven presets: a kiosk, a pharmacy, a hardware shop, a boutique,
a wholesaler, an agro-vet, an eatery. Each one flipped four booleans — track
expiry, track batches, track variants, sell bulk — and that was the whole of
"adapting to the business".

That was enough to hide a form field. It was not enough for a salon that sells
braids **and** shampoo, a workshop that holds a customer's phone for a week, or a
mobile-money agent whose day ends when the float is counted. Those are not
settings on a retail counter; they are different records.

This is what replaced the seven.

---

## 1 · Three layers, one direction

```
        business_category (11)          what kind of shop this is
                 │
                 ▼
             modules (9)              which panels the counter runs
                 │
                 ▼
   presets · nav · screens · writes   what anyone actually sees
```

The arrow only points down. A module never decides a category, and a screen never
decides a module. `lib/categories/registry.ts` is the only place the mapping
lives, and `scripts/check-categories.ts` is what keeps it true.

| Layer | File | Rule |
| --- | --- | --- |
| Category union | `types/domain.ts` → `BUSINESS_CATEGORIES` | **one** definition; everything else imports it |
| Module ids | `lib/categories/modules.ts` → `MODULE_IDS`, `MODULES` | each id carries a label and hint key, nothing else |
| Profile | `lib/categories/registry.ts` → `CATEGORY_PROFILES` | essentials (locked) + add-ons (owner-toggle) + a starter catalogue |
| Resolution | `resolveModules(code, settings)` | `MODULE_IDS ∩ (essentials ∪ allowed addons)` |
| Legacy bridge | `presetsFromModules()` / `presetsFor()` | the four booleans are *derived*, never a second opinion |

### Essential vs add-on

- **Essential** — the shape cannot work without it. A pharmacy without batches
  cannot answer "which box does this strip expire in?"; a salon without tickets
  has nowhere to write "Aisha's braids, deposit 10k, ready Friday". Essentials
  are shown locked in Settings, not hidden, so the owner can see what they are
  paying for in complexity.
- **Add-on** — useful, not constitutive. A kiosk may sell by the piece *and* by
  the sack (`bulk_to_unit`); a boutique may or may not grade its bales.

Adding a module the category does not offer is **ignored**, not honoured. That is
what stops a stale settings blob from a hybrid shop lighting up a kiosk's screen
with a float panel it has no money for.

---

## 2 · The eleven

| Code | Reads as | Essentials (locked) | Add-ons (owner's choice) | Counter |
| --- | --- | --- | --- | --- |
| `retail` | Kiosk / shop | — | batches, expiry, variants, bulk_to_unit, contractor_credit | goods |
| `pharmacy` | Pharmacy | batches, expiry | variants, bulk_to_unit, contractor_credit | goods |
| `hardware` | Hardware & building | bulk_to_unit | batches, variants, contractor_credit | goods |
| `boutique` | Boutique & thrift | variants | grading, batches, expiry | goods |
| `wholesale` | Wholesale | bulk_to_unit | batches, expiry, contractor_credit | goods |
| `agro_inputs` | Agro-vet | batches, expiry, bulk_to_unit | variants, contractor_credit | goods |
| `food_beverage` | Eatery / bakery / butchery | expiry | batches, prep_waste, variants, bulk_to_unit | goods |
| `salon` | Salon & barbershop | service_tickets | batches, expiry, variants, float_shifts, prep_waste | **mixed** |
| `workshop` | Repair & technical | service_tickets | batches, variants, contractor_credit, expiry | **mixed** |
| `momo_agent` | Mobile money & utility agent | float_shifts | service_tickets, batches, variants | **mixed** |
| `hybrid` | Custom | — | all nine | **mixed** |

*Mixed* means the counter takes a service line and a goods line in the same
basket. A salon sells a retouch (work, no stock) and a bottle of shampoo (stock)
on one receipt, and only the shampoo moves the shelf.

### Why "hybrid" is empty on purpose

A hybrid shop's starter catalogue is `[]`. There is no honest guess about what a
shop that repairs phones *and* sells airtime *and* runs a float keeps on the
shelf. Presets exist to remove typing, not to invent an inventory; the onboarding
wizard asks, and an empty catalogue is the correct answer to "we don't know yet".

---

## 3 · What each new shape needed

### Salons & barbershops — `service_tickets`

Duration, stylist, chair: the work is scheduled, so the ticket carries
`assigned_to` and `due_at`. Consumables (relaxer, dye) leave stock through the
normal sale line, not through the ticket — the ticket records **work and money
promised**, the till records **money taken**.

### Repair workshops — `service_tickets` + stages

The same table, read through different stages: a phone goes `queued →
in_progress → waiting_parts → ready → collected`. `item_description` is what
makes a ticket claimable ("Tecno Spark 8, cracked screen, IMEI …111"). A
workshop that cannot say which phone belongs to whom has lost the phone.

### Mobile-money agents — `float_shifts`

```
expected = opening_float + commissions − withdrawals
variance = counted − expected
```

The cashing-up moment, with the arithmetic in `lib/float.ts` as a pure function
so it can be wrong in exactly one place. A short shift is **recorded**, not
smoothed: `-2,500` goes into the audit trail with the agent's name.

### Hardware, agro-vets, boutiques, eateries

The depth the brief asked for, delivered as modules rather than new categories:
`bulk_to_unit` (a length cut from a length), `grading` (bale → grade A/B/C with
the landed cost spread by weight), `prep_waste` (a tray of chapati that did not
sell). Weight and fraction selling ride on the existing `kg`/`g` units rather than
a module of their own: a butchery selling 0.75 kg of beef is not a different kind
of shop, it is a shop whose unit is a kilogram. What these modules change is that
a shop can now be *given* the panel instead of having to know it is there.

---

## 4 · Adapting the interface without breaking the counter

| Surface | Adapts by | Never does |
| --- | --- | --- |
| Nav | `visibleNav(can, hasModule)` — permission **AND** module | grey out a destination it cannot use |
| Operations screen | tab bar built from the shop's modules | show an empty bench to a kiosk |
| Settings → Business shape | essentials locked, add-ons switchable | drop an add-on down the write path silently |
| POS | service lines skip `track_stock` | touch stock for work |
| Onboarding | starter catalogue per category | seed goods into a service-only shop |

The three things the brief said must not break, and how they are held:

1. **Offline-first IndexedDB.** Dexie goes to **v9** additively — two new stores,
   no field on an existing store changes meaning, every v8 row survives (pinned
   by `tests/categories.test.ts`).
2. **Ledger integrity.** Tickets and floats write through the same guard as
   everything else (`assertCanWrite("sale")` / `"shift"`), and every write leaves
   an audit row plus an outbox op. A deposit is *recorded*; the money moves at the
   till, on a payment row, where the ledger can see it.
3. **POS checkout speed.** The modules are read once per screen from IndexedDB
   (`useModules()`), not per keystroke, and no module adds a network call. A
   service line is *cheaper* than a goods line — it skips the stock path.

---

## 5 · Adding a twelfth category

1. Add the code to `BUSINESS_CATEGORIES` in `types/domain.ts`.
2. Add the profile to `CATEGORY_PROFILES` — the `Record` type makes a missing one
   a compile error.
3. Add `labelKey` / `blurbKey` to `LABEL_KEYS` / `BLURB_KEYS` (literal keys: the
   i18n guard reads literals, not template strings) and translate both packs.
4. Add a starter catalogue — or `[]`, with a reason.
5. If it needs a new panel, add the module to `MODULE_IDS`, then to the category.
6. `npx tsx scripts/check-categories.ts` — it will tell you which of the above
   you forgot, including the SQL enum value.

---

## 6 · What is still deliberately not here

- No per-category *report*. The bench and the float have screens; a salon's
  revenue-per-chair report is a reporting question, not a category question, and
  it belongs with the other reports.
- No scheduling. `due_at` is a promise, not a calendar: there is no "book Aisha
  for 2pm". That needs a conflict model the shop can trust more than a list.
- No commission split per staff member. `commissions` on a float is what the
  agent earned from the network, not what the shop pays its stylists.
