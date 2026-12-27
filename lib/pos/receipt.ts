/**
 * Receipt text.
 *
 * One string, three destinations: the thermal printer (monospace, 32 columns),
 * WhatsApp (a plain message the customer can keep), and the on-screen slip.
 * Keeping them identical means what the buyer receives is exactly what the
 * shop printed.
 */
import { PAYMENT_LABEL_KEY } from "@/lib/domain";
import { translate, type Translator, type TranslationKey } from "@/lib/i18n";
import { formatDate, formatTime, ugxPlain } from "@/lib/format";
import { withBasePath } from "@/lib/base-path";
import type {
  Branch,
  Business,
  EfrisRecord,
  EscrowTransaction,
  Payment,
  Sale,
  SaleItem,
} from "@/types/domain";

const WIDTH = 34;

const line = (left: string, right: string) => {
  const gap = Math.max(1, WIDTH - left.length - right.length);
  return `${left}${" ".repeat(gap)}${right}`;
};

const rule = (char = "-") => char.repeat(WIDTH);

const center = (text: string) => {
  const pad = Math.max(0, Math.floor((WIDTH - text.length) / 2));
  return `${" ".repeat(pad)}${text}`;
};

export function receiptText(args: {
  business: Business;
  branch: Branch;
  sale: Sale;
  items: SaleItem[];
  payments: Payment[];
  efris?: EfrisRecord | null;
  escrow?: EscrowTransaction | null;
  cashierName?: string;
  /**
   * The core promises this bill made. Printed as their own line under the total
   * so the customer can read what is refundable and by when, not just pay it.
   */
  cores?: readonly { core_part_name: string; expected_value_ugx: number; due_date: string }[];
  /** Intl locale for the printed date — the same one the screens use. */
  locale?: string;
  /**
   * The receipt is printed in the language of the person reading it. Callers
   * pass the active translator; scripts fall back to English.
   */
  t?: Translator;
}): string {
  const { business, branch, sale, items, payments } = args;
  const t: Translator = args.t ?? ((key: TranslationKey) => translate(key));
  const out: string[] = [];

  out.push(center(business.name.toUpperCase()));
  if (business.address) out.push(center(business.address));
  if (business.phone) out.push(center(business.phone.replace(/^\+256/, "0")));
  if (business.tin) out.push(center(`TIN ${business.tin}`));
  out.push(rule("="));
  out.push(line(branch.name, sale.receipt_no));
  out.push(
    line(
      `${formatDate(sale.sale_at, args.locale)} ${formatTime(sale.sale_at, args.locale)}`,
      args.cashierName ?? sale.served_by_name,
    ),
  );
  if (sale.customer_name) out.push(`${t("receipt.customer")}: ${sale.customer_name}`);
  out.push(rule());

  for (const item of items) {
    if (item.is_voided) continue;
    // The pack matters: "2 × Sack 50kg" is a very different ticket from
    // "2 × Half Kg (500g)", and a dispute over a delivery turns on exactly this.
    out.push(
      item.unit_name && item.base_unit_multiplier > 1
        ? `${item.product_name} · ${item.unit_name}`
        : item.product_name,
    );
    // What the guest chose on the dish, under the line it belongs to: the
    // receipt is what the kitchen and the customer argue from.
    for (const modifier of item.modifiers ?? []) out.push(`  · ${modifier}`);
    out.push(line(`  ${item.quantity} x ${ugxPlain(item.unit_price)}`, ugxPlain(item.line_total)));
    // An exclusive rule adds its tax at the till. Say so on the line itself,
    // otherwise the customer sees a price and a total that do not match and has
    // no way to tell whether they were overcharged.
    if (item.tax_basis === "exclusive" && (item.tax_amount ?? 0) > 0) {
      out.push(line(`  ${t("receipt.vatAdded")} ${item.tax_rate}%`, ugxPlain(item.tax_amount ?? 0)));
    }
  }

  out.push(rule());
  out.push(line(t("common.subtotal"), ugxPlain(sale.subtotal)));
  if (sale.discount_total > 0) out.push(line(t("receipt.discount"), `-${ugxPlain(sale.discount_total)}`));
  // Inclusive pricing: the tax is already inside the subtotal, and the line says
  // so. Exclusive pricing: it was added, so the wording has to change too.
  const taxAdded = items.some((item) => item.tax_basis === "exclusive" && (item.tax_amount ?? 0) > 0);
  out.push(line(t(taxAdded ? "receipt.vatAddedLine" : "receipt.vatIncluded"), ugxPlain(sale.tax_total)));
  if (sale.tax_total > 0) {
    // The other half of the same number: turnover without the tax. A VAT invoice
    // has to show both, and the shop's own figures have to reconcile to it.
    out.push(line(t("receipt.netExcl"), ugxPlain(sale.total - sale.tax_total)));
  }
  // Held money, named as held: the empties and the old part are inside the
  // total, but neither is a price the shop earned.
  if ((sale.deposit_total ?? 0) > 0) {
    out.push(line(t("deposit.cartLine"), ugxPlain(sale.deposit_total ?? 0)));
  }
  if ((sale.core_total ?? 0) > 0) {
    out.push(line(t("core.cartLine"), ugxPlain(sale.core_total ?? 0)));
  }
  out.push(line(t("receipt.total"), ugxPlain(sale.total)));
  for (const core of args.cores ?? []) {
    out.push(`  ${core.core_part_name}`);
    out.push(
      line(
        `  ${t("core.receiptDue", { date: formatDate(core.due_date, args.locale) })}`,
        ugxPlain(core.expected_value_ugx),
      ),
    );
  }

  if (payments.length) {
    out.push(rule());
    for (const p of payments) {
      out.push(line(t(PAYMENT_LABEL_KEY[p.method]), ugxPlain(p.amount)));
      // The reference is what the customer will quote if the money is ever
      // questioned, so it belongs on the paper receipt, not only in the drawer.
      if (p.reference && p.reference !== "cash") out.push(`  ${t("receipt.ref")}: ${p.reference}`);
    }
    const cash = payments.filter((p) => p.method === "cash").reduce((s, p) => s + p.amount, 0);
    const settled = payments.reduce((s, p) => s + p.amount, 0);
    if (cash > settled - cash + 0 && settled > sale.total) {
      out.push(line(t("receipt.change"), ugxPlain(settled - sale.total)));
    }
    if (sale.balance_due > 0) out.push(line(t("receipt.ebanjaBal"), ugxPlain(sale.balance_due)));
  }

  if (sale.fulfilment === "delivery") {
    out.push(
      `${t("receipt.delivery")}${sale.delivered_by ? ` · ${t("receipt.rider")}: ${sale.delivered_by}` : ""}`,
    );
  }

  if (args.escrow) {
    out.push(rule());
    out.push(`${t("receipt.escrowHeld")} · ${args.escrow.order_ref}`);
    out.push(t("receipt.escrowNote"));
    out.push(`${t("receipt.buyer")}: ${args.escrow.buyer_name} ${args.escrow.buyer_phone}`);
    if (args.escrow.courier) out.push(`${t("receipt.courier")}: ${args.escrow.courier}`);
  }

  out.push(rule());
  out.push(
    args.efris?.invoice_no
      ? `${t("receipt.efrisDoc")}: ${args.efris.invoice_no}`
      : t("receipt.efrisQueued"),
  );
  const footer =
    typeof business.settings?.receipt_footer === "string"
      ? (business.settings.receipt_footer as string)
      : t("receipt.thanks");
  out.push("");
  out.push(center(footer));
  out.push(center(t("receipt.poweredBy")));

  return out.join("\n");
}

/** wa.me link with the receipt pre-filled. Falls back to the share sheet. */
export function whatsappLink(text: string, phone?: string | null): string {
  const digits = (phone ?? "").replace(/[^\d]/g, "");
  const to = digits.startsWith("256") ? digits : digits.startsWith("0") ? `256${digits.slice(1)}` : digits;
  const body = encodeURIComponent(text);
  return to.length >= 11 ? `https://wa.me/${to}?text=${body}` : `https://wa.me/?text=${body}`;
}

/**
 * Visible order link shown to the buyer: `/pay?b=<business>&o=<order>`.
 *
 * Query parameters rather than path segments on purpose. The whole app is
 * statically exportable, and a dynamic `[businessId]/[orderRef]` route cannot be
 * exported without inventing parameters at build time. The tenant scope is
 * unchanged: the page refuses an order whose business id does not match.
 *
 * `withBasePath` matters here in a way it does not for in-app links: this string
 * is printed on a receipt and typed by a buyer, so on a sub-path host it must be
 * `/T1/pay?…`, not `/pay?…`.
 */
export function escrowLink(orderRef: string, businessId?: string | null): string {
  // `window` can exist without `location` (workers, test shims, prerender), so
  // the origin is read defensively rather than assumed.
  const origin =
    typeof window !== "undefined" && window.location?.origin
      ? window.location.origin
      : "https://app.hax.ug";
  const query = new URLSearchParams();
  if (businessId) query.set("b", businessId);
  query.set("o", orderRef);
  return `${origin}${withBasePath("/pay")}?${query.toString()}`;
}
