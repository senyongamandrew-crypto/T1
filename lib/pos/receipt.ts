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
import type { Branch, Business, EfrisRecord, EscrowTransaction, Payment, Sale, SaleItem } from "@/types/domain";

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
    out.push(line(`  ${item.quantity} x ${ugxPlain(item.unit_price)}`, ugxPlain(item.line_total)));
  }

  out.push(rule());
  out.push(line(t("common.subtotal"), ugxPlain(sale.subtotal)));
  if (sale.discount_total > 0) out.push(line(t("receipt.discount"), `-${ugxPlain(sale.discount_total)}`));
  out.push(line(t("receipt.vatIncluded"), ugxPlain(sale.tax_total)));
  out.push(line(t("receipt.total"), ugxPlain(sale.total)));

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
