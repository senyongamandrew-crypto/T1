/**
 * Everything the *284# bot is allowed to know, assembled in one pure function.
 *
 * The bot must not query the database itself: a USSD session is 20 seconds and
 * a gateway pays per request, so the world is built once and handed to the
 * reducer. Keeping it pure also means `scripts/check-growth.ts` can script a
 * whole session against the real seed without a browser.
 */

import type { UssdOrder, UssdProduct, UssdWorld } from "./ussd";
import type { CreditEntry, Product, PurchaseOrder, Sale, SaleItem, StockLevel } from "@/types/domain";

/**
 * Delivery PINs are issued per delivery note. The server stores only a bcrypt
 * hash (see 0007_growth.sql); the demo derives a stable 6-digit number from the
 * PO reference so the simulator, the paper note and the check script agree.
 */
export function demoDeliveryPin(poNo: string): string {
  let hash = 7;
  for (let i = 0; i < poNo.length; i += 1) hash = (hash * 31 + poNo.charCodeAt(i)) % 1_000_003;
  return String(100_000 + (hash % 900_000));
}

export type UssdWorldInput = {
  shopName: string;
  branchName: string;
  products: Product[];
  stockLevels: StockLevel[];
  sales: Sale[];
  saleItems: SaleItem[];
  orders: PurchaseOrder[];
  ledger: CreditEntry[];
  now?: Date;
};

export type UssdWorldResult = {
  world: UssdWorld;
  /** Purchase-order rows behind `world.orders`, so the caller can act on a PIN. */
  orders: PurchaseOrder[];
};

export function buildUssdWorld(input: UssdWorldInput): UssdWorldResult {
  const now = input.now ?? new Date();
  const productById = new Map(input.products.map((p) => [p.id, p]));
  const onHand = new Map(input.stockLevels.map((s) => [s.product_id, s]));

  // "Which items move?" is the only fair way to rank a menu of five.
  const soldQty = new Map<string, number>();
  for (const item of input.saleItems) {
    if (item.is_voided) continue;
    soldQty.set(item.product_id, (soldQty.get(item.product_id) ?? 0) + item.quantity);
  }

  const products: UssdProduct[] = [...soldQty.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 5)
    .map(([productId]) => {
      const p = productById.get(productId);
      const level = onHand.get(productId);
      return {
        id: productId,
        name: p?.name ?? "Item",
        sku: p?.sku ?? "—",
        on_hand: level?.quantity ?? 0,
        reorder_level: p?.reorder_level ?? 0,
        price: p?.sell_price ?? 0,
      };
    });

  const openOrders = input.orders
    .filter((o) => o.status === "sent")
    .sort((a, b) => (a.created_at ?? "").localeCompare(b.created_at ?? ""));

  const ussdOrders: UssdOrder[] = openOrders.map((o) => ({
    po_no: o.po_no,
    supplier_name: o.supplier_name,
    item_count: o.item_count,
    total: o.total,
    pin: demoDeliveryPin(o.po_no),
  }));

  const todayKey = now.toDateString();
  const todaysSales = input.sales.filter(
    (s) => s.status === "completed" && new Date(s.sale_at).toDateString() === todayKey,
  );

  const debtTotal = input.ledger.reduce((sum, e) => {
    if (e.entry_type === "credit_sale") return sum + Math.abs(e.amount);
    if (e.entry_type === "repayment") return sum - Math.abs(e.amount);
    return sum;
  }, 0);

  return {
    world: {
      shop_name: input.shopName,
      branch_name: input.branchName,
      products,
      orders: ussdOrders,
      today: {
        takings: todaysSales.reduce((s, x) => s + x.total, 0),
        receipts: todaysSales.length,
        profit: todaysSales.reduce((s, x) => s + (x.total - x.cost_total), 0),
        top_item: products[0]?.name ?? null,
      },
      debt_total: Math.max(0, debtTotal),
    },
    orders: openOrders,
  };
}
