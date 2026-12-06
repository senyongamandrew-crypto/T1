/**
 * Receipt text.
 *
 * One string, three destinations: the thermal printer (monospace, 32 columns),
 * WhatsApp (a plain message the customer can keep), and the on-screen slip.
 * Keeping them identical means what the buyer receives is exactly what the
 * shop printed.
 */
import { PAYMENT_META } from "@/lib/domain";
import { formatDate, formatTime, ugxPlain } from "@/lib/format";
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
}): string {
  const { business, branch, sale, items, payments } = args;
  const out: string[] = [];

  out.push(center(business.name.toUpperCase()));
  if (business.address) out.push(center(business.address));
  if (business.phone) out.push(center(business.phone.replace(/^\+256/, "0")));
  if (business.tin) out.push(center(`TIN ${business.tin}`));
  out.push(rule("="));
  out.push(line(branch.name, sale.receipt_no));
  out.push(line(`${formatDate(sale.sale_at)} ${formatTime(sale.sale_at)}`, args.cashierName ?? sale.served_by_name));
  if (sale.customer_name) out.push(`Customer: ${sale.customer_name}`);
  out.push(rule());

  for (const item of items) {
    if (item.is_voided) continue;
    out.push(item.product_name);
    out.push(line(`  ${item.quantity} x ${ugxPlain(item.unit_price)}`, ugxPlain(item.line_total)));
  }

  out.push(rule());
  out.push(line("Subtotal", ugxPlain(sale.subtotal)));
  if (sale.discount_total > 0) out.push(line("Discount", `-${ugxPlain(sale.discount_total)}`));
  out.push(line("VAT (incl.)", ugxPlain(sale.tax_total)));
  out.push(line("TOTAL", ugxPlain(sale.total)));

  if (payments.length) {
    out.push(rule());
    for (const p of payments) {
      out.push(line(PAYMENT_META[p.method].label, ugxPlain(p.amount)));
    }
    const cash = payments.filter((p) => p.method === "cash").reduce((s, p) => s + p.amount, 0);
    const settled = payments.reduce((s, p) => s + p.amount, 0);
    if (cash > settled - cash + 0 && settled > sale.total) {
      out.push(line("Change", ugxPlain(settled - sale.total)));
    }
    if (sale.balance_due > 0) out.push(line("Kukopa (balance)", ugxPlain(sale.balance_due)));
  }

  if (args.escrow) {
    out.push(rule());
    out.push(`ESCROW HELD · ${args.escrow.order_ref}`);
    out.push("Funds release on delivery PIN.");
    out.push(`Buyer: ${args.escrow.buyer_name} ${args.escrow.buyer_phone}`);
    if (args.escrow.courier) out.push(`Courier: ${args.escrow.courier}`);
  }

  out.push(rule());
  out.push(
    args.efris?.invoice_no
      ? `EFRIS Fiscal Doc: ${args.efris.invoice_no}`
      : "EFRIS: queued offline (no fiscal doc yet)",
  );
  const footer =
    typeof business.settings?.receipt_footer === "string"
      ? (business.settings.receipt_footer as string)
      : "Thank you — Webale nyo!";
  out.push("");
  out.push(center(footer));
  out.push(center("Powered by Hax"));

  return out.join("\n");
}

/** wa.me link with the receipt pre-filled. Falls back to the share sheet. */
export function whatsappLink(text: string, phone?: string | null): string {
  const digits = (phone ?? "").replace(/[^\d]/g, "");
  const to = digits.startsWith("256") ? digits : digits.startsWith("0") ? `256${digits.slice(1)}` : digits;
  const body = encodeURIComponent(text);
  return to.length >= 11 ? `https://wa.me/${to}?text=${body}` : `https://wa.me/?text=${body}`;
}

/** Visible order link shown to the buyer (the real deployment serves /pay/:ref). */
export const escrowLink = (orderRef: string) => `https://hax.ug/pay/${orderRef}`;
