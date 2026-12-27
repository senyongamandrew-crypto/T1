# The kitchen: menu items, raw stock, sides and the deduction

> Applies to the `food_beverage` category — bar, restaurant, café, lounge.
> Every other category is unchanged: one catalogue, one unit, one form.

A kitchen holds two catalogues at once, and confusing them is how a till charges
a guest for a kilo of chicken or refuses to sell a plate because the shelf count
of plates is zero. Hax keeps them apart at the top and hides the complicated
half until the owner asks for it.

## 1. Three doors, two sides of Stock Control

Every row belongs to exactly one class, written on the product as `item_role`
(`types/domain.ts`) and read through `itemRoleOf()` in `lib/menu/kitchen.ts`:

| `item_role` | What it is | Till | QR menu | Receive Stock |
| --- | --- | --- | --- | --- |
| `MENU_ITEM` | A prepared dish, a main sauce, a combo | yes | yes | **never** |
| `BAR_RETAIL_ITEM` | A sealed drink: soda, beer, water | yes | yes | yes, by crate |
| `RAW_INGREDIENT` | Meat, rice, oil, gas, charcoal | **never** | **never** | yes, in kg/L |

An absent `item_role` is derived: `role: "ingredient"` is raw stock; a stocked
menu row sold in `bottle`/`can`/`glass`/`shot`/`jug`/`crate` (or one carrying a
bar price list) is a drink; anything else the till sells is a dish. That is why
every product written before the split still lands on the right side.

`/stock` opens on **Menu & drinks** — both front-door classes in one list, with
their selling units and a one-press **Available / Sold out** toggle on every row.
The second toggle, **Kitchen purchases**, is `RAW_INGREDIENT` only, in kitchen
units (`kg`, `g`, `L`, `ml`, `sack`, `bunch`, `tray`).

The rule that matters: **raw stock never reaches a customer.** `isFrontDoorItem()`
is the filter used by the till (`features/pos/use-pos-data.ts`), by the guest
price path (`lib/orders/guest.ts`) and by the published QR menu
(`lib/marketing/menu.ts`, which additionally requires `show_on_qr_menu !== false`).
An ingredient has no selling price at all — `validateLadder` accepts a zero price
only for `role: "ingredient"`.

## 1a. Receive Stock is a back-door screen

`features/inventory/intake-sheet.tsx` offers only `isReceivableItem()` rows:
drinks and raw stock. A prepared dish is not a delivery — there is no carton of
"Chicken plate × 24" on any invoice — so searching a dish name shows
*"Prepared dish — record its raw ingredients under Kitchen purchases instead, or
toggle its availability in Menu & drinks"*, and scanning one says the same.

Raw stock skips the package/pieces editor entirely (`receivesInPacks()` is false
for `RAW_INGREDIENT`): the line is **name, quantity in the unit, and the total
cost**. A crate of 24 bottles keeps the ladder, because that is how it arrives.
Either way the money posts as one `stock_purchase` expense — COGS, never
overhead.

Selling units are words a waiter uses: `Plate`, `Portion`, `Dish`, `Bowl`,
`Platter`, `Glass`, `Shot`, `Bottle`, `Jug`, `Can`. Buying units are the words a
market uses. Nobody types `PCS` to sell a plate of food.

## 2. Add a dish in four answers

`features/inventory/dish-sheet.tsx` asks, in order: **Item type** (prepared dish
or direct drink/item), **name**, **category** (Food/Dishes, Drinks/Bar, Combos,
Extras), **selling unit**, **price**, **available or sold out**. That is the
whole form a cook sees by default, and it is enough to sell.

Two sections sit collapsed underneath, and neither is required:

- **Sides / choices** — a group title, the options with their optional extra
  charge, and a minimum and maximum. The extra is *additive*: the plate's price
  plus the side's, which is how the guest reads "Chips +2,000" on the board.
- **Ingredients / recipe** — the bill of materials, in the units the kitchen
  already counted. It prices the plate (`lib/recipes/cost.ts`) and reports the
  **estimated food cost** and profit margin. An owner who will not build a
  recipe types a **manual food cost** instead, and the margin report still has
  something true to say.

The advanced half is `RecipeCard`, the same panel the warehouse product form
uses: one place prices a plate, one place deducts it.

A prepared dish is written `track_stock: false` on purpose. The recipe owns the
stock; asking the kitchen to also count plates is two truths about one dinner.
A direct item (a bottle of soda, a sealed yoghurt) *is* counted, because it has
a shelf of its own.

## 3. The till asks once

`ProductBrowser` groups tiles by category for a kitchen, and a tile with no
choices goes straight into the cart — that is the tap a busy bar counts in
seconds. A tile *with* choices opens `ChoiceDialog` instead: one sheet, the
choices with their extras, a running total, one button.

The pick becomes part of the line's identity: `choices` (`group:opt+opt`) joins
`CartLine.key`, so the same dish with matooke and with chips are two lines, and
the same combination twice is one line of two. The price of a line with
modifiers is never recomputed from the product — the product has no
"with chips" price to recompute from. The words are frozen into
`SaleItem.modifiers` (at most twelve) and printed under the line on the receipt,
in the on-screen receipt and the 32-character text one.

## 4. Selling a plate takes its ingredients off the shelf

Inside `completeSale`, in the same IndexedDB transaction as the receipt and
offline, the till reads the recipe and writes one `recipe_deduction` movement
per raw material, with `reference_type: "sale"` and the sale id. Consequences:

- the raw-stock row drops immediately, and crossing its reorder level raises the
  ordinary **Low Stock** alert — same badge, same filter, no new machinery;
- the cost of the plate follows the stock, so the margin report is a ledger
  rather than an opinion;
- a dish with **no recipe** still sells. Nothing is deducted, the sale records,
  and the dish stays available until the kitchen marks it **Sold Out** in one
  tap. A `sold_out` dish is unavailable at the till *and* on the guest menu.

## 4a. The menu is a card grid, not a list

The till (`features/pos/product-grid.tsx`, `MenuCard`) and the guest's page
(`features/marketing/public-menu-screen.tsx`, `DishCard`) render the same four
things in the same order: **picture** (`menu_photo_url` / `photo_url`, or the
dish's own emoji when nobody has uploaded one), the **full name over two lines**,
the price in UGX with a `Sold out` badge when the kitchen has finished, and a
single full-width **Add / Order** button. Two columns on a phone, three or four
on a tablet. A dish with accompaniments opens the picker from that button; a dish
without one goes straight into the invoice.

Category chips carry the section's own emoji, so the strip is scannable before
anybody reads a word. Buying cost, margin and the SKU never appear on this
screen — they belong to Stock Control, not to the person taking an order.

## 4b. The invoice, on both widths

Wide: a sticky right-hand **Invoice** (`cart-panel.tsx`) with the lines, the
payment summary (subtotal, discount, total) and the four tender chips; choosing
one opens the checkout sheet on that rail with the amount already filled.
Narrow: the same component inside a sheet, opened by the sticky
`View order · N items · UGX total` bar.

## 5. Why the badges moved

`LOW STOCK` and `SOLD OUT` used to sit beside the name and squeeze it to one
letter on a narrow phone. A stock card is now three horizontal rows: **name over
the full width** with one state badge at its end (`Sold out`, `Out of stock`,
`Low stock`, `Available`), a **metadata line** (SKU, on hand, buying, selling,
margin, reorder, expiry, bin) and an **action row** of evenly spaced buttons
(`Sold out / Back on`, `Edit`, `Receive stock`, `Open as tester`, `Write off`) —
so the buttons can never squeeze a dish called "Grilled Chicken with Matooke and
Groundnut Sauce" into three initials.

## 6. Front door vs back door: the profit statement

`lib/ledgers/pnl.ts` computes one statement for a period, from rows in hand:

- **revenue** — completed sales in the window (voided and deleted rows excluded);
- **COGS** — expenses in the `stock_purchase` category, i.e. raw ingredients and
  restocked drinks;
- **gross profit** = revenue − COGS;
- **running costs** — every other expense category (rent, wages, power,
  transport, licences, tax);
- **net profit** = gross profit − running costs.

`components/shared/profit-panel.tsx` draws it with a Today / This week / This
month switch, in **Ledgers → Expenses** and at the top of **Growth**. Nothing is
stored or estimated, and nothing divides by a missing recipe cost: a dish with no
recipe still counts in revenue, so an owner who never builds a BOM sees an honest
number instead of `0.0000`.

## Tests

`tests/front-door.test.ts` pins the doors themselves: the three-way
classification and its derivation, raw stock refused by every customer-facing
predicate and by the published page even with the QR switch on, a prepared dish
refused by Receive Stock, a crate of beer landing as 48 bottles, and the
acceptance sum — 750,000 sold against 300,000 bought is 450,000 gross, with
overhead taken off after. `tests/kitchen.test.ts` pins the four other promises: purity of the role filter and
the choice rules, two combinations staying two cart lines, a sale deducting two
eggs and one chapati through `completeSale` with the movement pointing at the
sale, and a recipe-less dish selling while a sold-out one disappears from the
guest menu.
