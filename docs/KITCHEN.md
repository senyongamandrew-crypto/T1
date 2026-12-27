# The kitchen: menu items, raw stock, sides and the deduction

> Applies to the `food_beverage` category — bar, restaurant, café, lounge.
> Every other category is unchanged: one catalogue, one unit, one form.

A kitchen holds two catalogues at once, and confusing them is how a till charges
a guest for a kilo of chicken or refuses to sell a plate because the shelf count
of plates is zero. Hax keeps them apart at the top and hides the complicated
half until the owner asks for it.

## 1. Two sides of Stock Control

`/stock` opens on **Menu Items**. A second toggle — **Raw Stock / Ingredients** —
shows what the kitchen buys, in kitchen units (`kg`, `g`, `L`, `ml`, `sack`,
`bunch`, `tray`, `crate`). The toggle carries both counts.

The rule that matters: **raw stock never reaches the till.** `roleOf()` in
`lib/menu/kitchen.ts` treats an absent `role` as `"menu"`, so every product
written before the split still sells; `isMenuProduct()` is the filter used by
the till (`features/pos/use-pos-data.ts`) and by the published QR menu
(`lib/marketing/menu.ts`). An ingredient has no selling price at all —
`validateLadder` accepts a zero price only for `role: "ingredient"`.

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

## 5. Why the badges moved

`LOW STOCK` and `SOLD OUT` used to sit beside the name and squeeze it to one
letter on a narrow phone. They now sit on the secondary line with the SKU and
the quantity, so the name owns the full width — a dish called "Grilled Chicken
with Matooke and Groundnut Sauce" is readable in the list it is managed from.

## Tests

`tests/kitchen.test.ts` pins the four promises: purity of the role filter and
the choice rules, two combinations staying two cart lines, a sale deducting two
eggs and one chapati through `completeSale` with the movement pointing at the
sale, and a recipe-less dish selling while a sold-out one disappears from the
guest menu.
