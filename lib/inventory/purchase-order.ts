/**
 * Purchase orders as a supplier's basic phone will receive them.
 *
 * Ugandan wholesalers do not have a portal. They get a WhatsApp message, an SMS
 * or a USSD push on a feature phone, and a human reads it out to the loader.
 * So the message is plain text, short lines, no tables — and it carries the
 * shop name, the branch and a reference they can quote back.
 */

import { prettyPhone, ugxPlain } from "@/lib/format";
import { unitLabel, purchaseOrderTotal } from "./costing";
import { whatsappUrl } from "./gateway";
import type { PurchaseOrderItem, Supplier } from "@/types/domain";

export type PoMessageInput = {
  poNo: string;
  businessName: string;
  branchName: string;
  supplier: Pick<Supplier, "name" | "contact_name" | "phone" | "terms">;
  items: PurchaseOrderItem[];
  note?: string | null;
  createdAt?: Date;
};

/** WhatsApp renders *bold*; SMS shows the asterisks. Acceptable both ways. */
export function buildPurchaseOrderMessage(input: PoMessageInput): string {
  const when = (input.createdAt ?? new Date()).toLocaleDateString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
  const total = purchaseOrderTotal(input.items);
  const lines: string[] = [];

  lines.push(`*PURCHASE ORDER ${input.poNo}*`);
  lines.push(`${input.businessName} — ${input.branchName}`);
  lines.push(`${when}`);
  lines.push("");
  lines.push(`To: ${input.supplier.name}`);
  if (input.supplier.contact_name) lines.push(`Attn: ${input.supplier.contact_name}`);
  lines.push("");

  input.items.forEach((item, index) => {
    const lineTotal = Math.round(item.quantity) * Math.round(item.unit_cost);
    // "3 × Sack 50kg" is an order the loader can pick; "3 kg" of a product sold
    // in sacks is a number nobody in the warehouse can act on.
    const pack = item.unit_name
      ? `${Math.round(item.quantity)} × ${item.unit_name}`
      : unitLabel(item.quantity, item.unit);
    lines.push(
      `${index + 1}. ${item.name} — ${pack} @ ${ugxPlain(item.unit_cost)} = ${ugxPlain(lineTotal)}`,
    );
  });

  lines.push("");
  lines.push(`*TOTAL: UGX ${ugxPlain(total)}* (${input.items.length} item${input.items.length === 1 ? "" : "s"})`);
  if (input.supplier.terms) lines.push(`Terms: ${input.supplier.terms}`);
  if (input.note?.trim()) lines.push(`Note: ${input.note.trim()}`);
  lines.push("");
  lines.push(`Reply OK to confirm. Ref ${input.poNo}`);

  return lines.join("\n");
}

/** The SMS-sized version for a feature phone (160 chars per part, no markup). */
export function buildShortOrderMessage(input: PoMessageInput): string {
  const total = purchaseOrderTotal(input.items);
  return [
    `${input.poNo} ${input.businessName}`,
    `${input.items.length} items UGX ${ugxPlain(total)}`,
    `Reply OK to confirm delivery`,
  ].join(". ");
}

/** WhatsApp deep link — works on the phone, degrades to web.whatsapp.com. */
export function whatsappHref(phone: string, message: string): string {
  // One implementation of the transport, in the gateway adapter — this is the
  // old name kept for the modules that already import it.
  return whatsappUrl({ poNo: "", supplierName: "", phone, message, itemCount: 0, total: 0 });
}

/** A PO number the owner can read over the phone: PO-0007. */
export function nextPoNo(existing: { po_no: string }[]): string {
  const highest = existing.reduce((max, po) => {
    const n = Number.parseInt(po.po_no.replace(/[^\d]/g, ""), 10);
    return Number.isFinite(n) && n > max ? n : max;
  }, 0);
  return `PO-${String(highest + 1).padStart(4, "0")}`;
}

/** Human line for the PO book: "Situku Hardware · 4 items · UGX 2,140,000". */
export function describeOrder(input: {
  supplier_name: string;
  item_count: number;
  total: number;
}): string {
  return `${input.supplier_name} · ${input.item_count} item${input.item_count === 1 ? "" : "s"} · UGX ${ugxPlain(input.total)}`;
}

export function supplierContactLine(supplier: Pick<Supplier, "phone" | "contact_name">): string {
  return [supplier.contact_name, prettyPhone(supplier.phone)].filter(Boolean).join(" · ");
}
