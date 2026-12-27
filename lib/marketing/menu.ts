/**
 * Turning the shop's own catalogue into the page a customer's phone reads.
 *
 * The public menu is a **snapshot**, not a query: the customer's phone cannot see
 * the shop's IndexedDB, and the shop cannot serve a request with the radio off.
 * Publishing copies what is true now — name, price, description, whether the
 * shelf has any — into one row that the public page fetches in a single read.
 * That row is rewritten whenever the till's price or the shelf changes, so the
 * menu can be a few seconds old but never a lie about the price.
 *
 * Availability is the one live fact that matters most: an item with
 * `track_stock` and nothing on the shelf shows as **Out of stock**, and the
 * public page cannot be argued with at the counter.
 */

import type {
  Branch,
  Business,
  Category,
  Product,
  PublicMenuPayload,
  PublicMenuItem,
  QrStation,
  StockLevel,
} from "@/types/domain";
import { marketingSettingsOf, slugify } from "./gate";
import { choiceGroupsOf, isMenuProduct } from "@/lib/menu/kitchen";
import { withBasePath } from "@/lib/base-path";

/** Items per category at publish time: everything visible, in the till's order. */
export type MenuInputs = {
  business: Business;
  branch: Branch | null;
  products: Product[];
  levels: StockLevel[];
  categories: Category[];
  stations: QrStation[];
  now?: Date;
};

/**
 * Is this product on the menu, and does the shelf have it?
 *
 * `show_on_qr_menu === false` hides it; absent means visible (see the Product
 * type: a shop turning the module on should see its real menu, not a blank one).
 */
export function menuItemFrom(
  product: Product,
  level: StockLevel | undefined,
  categoryName: string,
): PublicMenuItem {
  const onShelf = level?.quantity ?? null;
  const available =
    product.is_active !== false &&
    product.show_on_qr_menu !== false &&
    // The kitchen's "sold out" reaches the guest's phone too: the menu is the
    // one place a customer decides what to order, so it cannot promise a dish
    // the pass has already run out of.
    product.sold_out !== true &&
    (!product.track_stock || (onShelf ?? 0) > 0);
  return {
    id: product.id,
    name: product.name,
    description: (product.menu_description ?? "").trim() || null,
    price: Math.round(product.sell_price),
    category_id: product.category_id,
    category_name: categoryName,
    emoji: product.emoji ?? null,
    photo_url: product.menu_photo_url ?? null,
    available,
    is_service: product.track_stock === false,
    // The sides travel with the dish, prices and availability included: the
    // guest's phone cannot ask the shop what is in the kitchen today.
    choice_groups: choiceGroupsOf(product),
  };
}

/** The whole payload: one object, no joins, safe to cache on a phone. */
export function buildMenuPayload(input: MenuInputs): PublicMenuPayload {
  const { business, branch, products, levels, categories, stations } = input;
  const settings = marketingSettingsOf(business);
  const categoryName = (id: string | null) =>
    (id && categories.find((row) => row.id === id)?.name) || "Menu";

  const levelOf = (productId: string) =>
    levels.find((level) => level.product_id === productId && (!branch || level.branch_id === branch.id));

  const items = products
    .filter((product) => product.deleted_at === null && product.is_active !== false)
    // Raw stock is not a menu. A guest scanning the table must never read
    // "Chicken (whole) — 5 kg"; the ingredient list is the kitchen's, not the
    // dining room's.
    .filter((product) => isMenuProduct(product))
    .filter((product) => product.show_on_qr_menu !== false)
    .map((product) => menuItemFrom(product, levelOf(product.id), categoryName(product.category_id)))
    .sort(
      (a, b) =>
        a.category_name.localeCompare(b.category_name) ||
        Number(b.available) - Number(a.available) ||
        a.name.localeCompare(b.name),
    );

  return {
    version: 1,
    slug: settings.slug,
    business_id: business.id,
    business_name: business.name,
    logo_emoji: business.logo_emoji ?? null,
    logo_url: business.logo_url ?? null,
    district: business.district ?? null,
    branch_id: branch?.id ?? null,
    branch_name: branch?.name ?? null,
    currency: "UGX",
    reward_label: settings.reward_label,
    reward_expiry_days: settings.reward_expiry_days,
    items,
    stations: stations
      .filter((station) => station.is_active !== false && station.deleted_at === null)
      .map((station) => ({ code: station.code, name: station.name, kind: station.kind })),
    published_at: (input.now ?? new Date()).toISOString(),
  };
}

export { slugify };

/**
 * The address a QR code carries.
 *
 * A query string rather than `/m/:slug`, because the app is exported as static
 * files onto GitHub Pages: a path segment per shop would need an HTML file per
 * shop at build time, and shops are created while the build is already deployed.
 * One page that reads `?b=` works for every shop, keeps the QR short (a shorter
 * code scans faster on a cheap camera) and survives the app moving under a
 * sub-path unchanged.
 *
 * `s` is the station code, so the menu knows the customer is at Table 3 without
 * asking them.
 */
export function publicMenuPath(slug: string, stationCode?: string | null): string {
  const params = new URLSearchParams({ b: slug });
  if (stationCode) params.set("s", stationCode);
  return `/m?${params.toString()}`;
}

/** The absolute URL, for the QR code and the printed card. */
export function publicMenuUrl(slug: string, stationCode?: string | null, origin?: string): string {
  const base = origin ?? (typeof window !== "undefined" ? window.location.origin : "");
  return `${base}${withBasePath(publicMenuPath(slug, stationCode))}`;
}
