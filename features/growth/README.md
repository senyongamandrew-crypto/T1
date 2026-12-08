# features/growth — Module 4 (Growth)

The three audiences a shop has to satisfy to grow: a lender, URA, and the people
who work for it on phones that are not smartphones.

| File | Responsibility |
| --- | --- |
| `growth-screen.tsx` | three tabs; the tax tab only exists for Manager/Owner |
| `use-growth-data.ts` | one live query: score, offer, VAT split, EFRIS queue, bot world |
| `capital-tab.tsx` | score ring, five weighted components, the offer card, next steps |
| `tax-tab.tsx` | VAT status switch, three VAT buckets, what is due, EFRIS queue, tax calendar |
| `ussd-tab.tsx` | the `*284#` handset and the WhatsApp thread, both live simulators |

## The capital score

Five inputs, each scored 0–100 and weighted, so the total is explainable:

| Component | Weight | Reads |
| --- | --- | --- |
| Sales consistency | 28% | how many days in the last 90 had any sale |
| MoMo inflow | 22% | value of money that arrived through a telco |
| Stock turnover | 20% | COGS ÷ average stock value |
| Kukopa repayment | 25% | repaid ÷ (repaid + still overdue) over 90 days |
| Time trading | 5% | age of the book |

A shop with no credit history gets a neutral 60 on repayment rather than a zero:
punishing a shop for never having borrowed is how good traders stay unfunded.

## The offer

Tiers at 80 / 65 / 55 points pay UGX 1.5m / 1m / 500k, always capped at **half a
month's takings** and rounded down to the nearest 50,000. Terms are printed on
the card — 2.5% a month flat, 12 weekly instalments, no arrangement fee, no
collateral, no guarantor — and `basis` states which rule bound the amount. The
screen never applies for anything.

## VAT

Ugandan VAT is **inside** the shelf price, so the tax is `18/118` of the gross,
never 18% on top. Lines are split three ways — standard, zero-rated (exports:
0% but still taxable) and exempt (medicines, unprocessed food: no VAT, no
credit) — because adding zero-rated and exempt together overstates the credit a
shop can claim. Registration is compulsory above UGX 150m a year; below it the
panel shows the presumptive band and what the next band would cost.

`products.vat_class` is an explicit column, not an inference from `tax_rate`,
and the switch between VAT-registered and presumptive is Owner-only and audited.

## EFRIS

The queue lists every receipt URA has not accepted, with the rejection reason in
URA's own words. Pushing one back is a Manager action that writes
`efris_submitted` to the audit log — a rejected receipt is not a lost receipt,
it is a receipt URA cannot see.

## The phone bot

`lib/growth/ussd.ts` is a pure reducer: `(session, key) → session`. It covers the
same shortcode for four callers — Owner, Cashier, Supplier, Boda rider — and the
cashier branch deliberately omits profit, which is the cheapest way to prove
that permissioning survives a 182-character screen.

Delivery confirmation is the one write: the rider types the 6-digit PIN from the
delivery note, and a correct PIN receives the purchase order, writes the audit
row and queues the sync op. Three wrong tries close the session and the attempt
is recorded.

The WhatsApp thread maps typed words onto the same tree, because "Do we have
sugar?" is a sentence, not a keypress.
