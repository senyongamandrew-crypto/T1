# Whole-system audit — December 2026

A pass over every route, panel and write path, looking for the things a demo
hides: panels with no data behind them, buttons that do nothing, English leaking
into a Luganda screen, and screens with nowhere to land when they fail.

The audit is reproducible: `npm run check:all` runs the same 16 checks a release
does, and `npm run check:ui` (new) is the static guard for everything below.

---

## 1 · What was checked

| Surface | How it was checked |
| --- | --- |
| 6 module routes + 4 public routes | every route hit over HTTP; nav items resolved against `app/**/page.tsx` |
| 75 components | static scan: dead links, unlabelled controls, gradients/blur, literals |
| 27 IndexedDB stores | seeded and counted per branch; no store left empty that a panel reads |
| 16 check scripts | run end to end |
| 937 locale keys × 10 languages | `check:i18n` (coverage, placeholders, unused keys) |
| Money, stock, credit, tax paths | existing scenario suites, re-run |

## 2 · What was broken, and what was done

### Inactive / dishonest panels

1. **Settings → Devices was pinned to the demo phone.**
   The "this phone" badge was `d.id === "dev_techo_kkb"` — a hardcoded seed id,
   so on any real business no device was ever "this phone", and the panel had no
   action at all. Now the badge reads `session.device_id`, the row shows when the
   device was last seen, and **Remove** revokes a device (Owner only): the row is
   deleted, an `audit_logs` row records who removed it, and a `delete` op rides
   the outbox. A phone cannot revoke itself.
2. **`*284#` in the Growth tab looked like a live telco service.**
   The supplier gateway was already labelled a placeholder; the customer/bot tab
   was not. It now carries the same `Demo — placeholder code` badge and states
   plainly that no carrier is connected.
3. **A conflict banner with no way out.** The sync drawer explained conflicts
   and then offered nothing; `retryOp()` and `discardConflict()` existed in
   `lib/db/sync.ts` but no control called them, so the red badge could never
   clear (the sample shop even ships one conflicted op). Each stuck row now
   shows its error, a **Push again** for anyone and a **Discard** for a
   Manager/Owner, and `check-db` proves both settle the row.
4. **Empty panels had no explanation.** The dashboard alerts feed and the POS
   escrow queue rendered a bare icon with a title. Both now say what "empty"
   means on that panel, and `check:ui` fails if a new `EmptyState` ships without
   a description.

### Numbers that did not agree with each other

5. **Receive-stock showed a per-gram cost beside a pack quantity.**
   The line header printed the raw base quantity (`122000 g`) and the
   per-base-unit average (`2.8`) next to fields that take a pack and a pack
   price. It now reads `61 × 2 Kg on hand · buying 5 600`, the same convention
   the master list and the order sheet use.

### Language

6. **Dates ignored the selected language.** The dashboard masthead, the receipt,
   the reminder SMS date and the plan trial date all used `toLocaleDateString
   ("en-GB")`. They go through `useFormat()` now, and `useFormat` gained
   `longDate()` for the masthead. The growth tax period label follows the
   interface locale too.
7. **Hardcoded English in settings and toasts.** `TIN`, `District`, `Phone`,
   `EFRIS device`, `current`, `this phone`, `synced`, `seen …`, `Rebuild`, the
   version line, the sync dots' tooltips, the dialog close label, the WhatsApp
   status line and the POS "no product for …" toast are all dictionary keys now
   (English + Luganda, so the complete packs stay complete).
8. **A sample MoMo message used the demo owner's name** inside the parse box,
   which is the kind of demo identity the product must not carry. Replaced with
   a neutral sender.

### Failure paths

9. **There was no error boundary and no 404.** A thrown render showed a stack
   trace; a mistyped URL showed Next's default page. Added `app/error.tsx`
   (plain explanation, digest for support, retry without reloading, link home),
   `app/not-found.tsx` (branded, translated) and `app/(app)/loading.tsx`
   (skeleton while a module's chunk lands). `useSafeT()` was added so a boundary
   still works if the dictionary context is gone.

### A number that looked like a bug

11. **Debtor totals did not change with the branch.** Credit follows the
    customer, not the counter, so the totals are business-wide — but the screen
    header names the branch and the old panel said nothing. It now says so, and
    separates "collections this month" (branch) from balances (business).

### Docs that described a finished product as unfinished

12. The README still called Settings "a preview shell" and the multi-unit shelf
    "schema + data layer (UI next)" after both shipped. Corrected, and the
    audit is linked from `docs/AUDIT.md`.

### Touch targets

10. The settings theme segmented control was 28 px tall and the sync icon buttons
   28 px square. Both are 36/40 px now, in line with the rest of the chrome.

## 3 · What was checked and deliberately left alone

- **`*284#` simulators.** Both keep their full menu trees and reducers; they are
  the adapter contract a live aggregator plugs into. They are labelled, not
  removed (see `lib/inventory/gateway.ts`, `lib/growth/ussd.ts`).
- **Demo escrow PINs (`pos.demoPin`).** The escrow table stores only a hash, so
  the seeded orders publish their PIN out-of-band purely so the flow can be
  tried. It is labelled "Demo PIN" in the UI.
- **`DEMO_PINS`, `role.demoSwitch`, "Rebuild demo data".** Demo affordances, all
  labelled as such, all scoped to the sample tenant.
- **Read-only financial panels** (tax obligations, capital offer). Lending and
  URA filing happen outside the app; the panels state the figure and the basis
  instead of offering a fake "apply" button.
- **Numbers in `en-UG`.** Digit grouping is identical across the ten packs;
  money and quantities stay in one numeric format while the words around them
  translate.

## 4 · New guard: `npm run check:ui`

Static rules that would have caught items 1, 2, 3, 5 and 6 before they shipped:

```
navigation         every nav destination is a real route; no orphan route
modules            every *-screen.tsx is rendered by a page, behind a permission gate
demo identity      no tenant / branch / device / staff / owner id in features/ or components/
one clock          no hardcoded locale in date formatting under features/
dead controls      no href="#", no console.log, no alert(), no debugger
failure paths      error boundary, 404 and loading skeleton exist; toasts are translated
design system      no gradients, glass blur or glows
empty panels       every EmptyState carries a title and a description
```

## 5 · Verification

```
npx tsc --noEmit           0 errors
npm test                   64 tests pass
npm run check:all          16 suites, all green
  i18n                     10 languages · 937 keys · 2 complete packs
  ui                       75 components · 10 routes · 52 lib files
  tenancy                  2 tenants isolated, RLS enforced
  db                       offline layer + device revocation + sync queue
  seed / shifts / credit / branches / pos / voice / inventory / ledgers / growth / dashboard
npm run build              production build compiles
next start                 6 module routes + onboarding + pay page return 200
```
