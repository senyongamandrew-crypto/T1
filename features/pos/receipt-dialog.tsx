"use client";

import * as React from "react";
import { CheckCircle2, Copy, MessageCircle, Printer, Plus, Timer } from "lucide-react";
import { toast } from "sonner";
import { useSession } from "@/components/providers/session-provider";
import { useI18n } from "@/lib/i18n/provider";
import { useFormat } from "@/lib/i18n/format";
import { useLiveQuery } from "dexie-react-hooks";
import { getDb } from "@/lib/db";
import { receiptText, whatsappLink } from "@/lib/pos/receipt";
import { useLabels } from "@/lib/i18n/labels";
import { ugxPlain } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { CompletedSale } from "@/lib/db/pos";

export function ReceiptDialog({
  result,
  open,
  onClose,
  onNewSale,
}: {
  result: CompletedSale | null;
  open: boolean;
  onClose: () => void;
  onNewSale: () => void;
}) {
  const { t, intlLocale } = useI18n();
  const fmt = useFormat();
  const labels = useLabels();
  const { business, branch, staff } = useSession();

  /**
   * The fiscal document for this sale, if URA has accepted it. A shop that is
   * offline keeps the placeholder line; once the EFRIS record comes back with an
   * invoice number, the same receipt prints the real one — and the number is
   * never invented locally.
   */
  const efris = useLiveQuery(async () => {
    if (!result) return null;
    const row = await getDb().efris_tax_records.where("sale_id").equals(result.sale.id).first();
    return row?.invoice_no ? row : null;
  }, [result?.sale.id]);

  const text = React.useMemo(() => {
    if (!result || !business || !branch) return "";
    return receiptText({
      business,
      branch,
      sale: result.sale,
      items: result.items,
      payments: result.payments,
      escrow: result.escrow,
      efris,
      cores: result.coreEntries,
      cashierName: staff?.full_name ?? result.sale.served_by_name,
      locale: intlLocale,
      t,
    });
  }, [result, business, branch, staff, t, intlLocale, efris]);

  if (!result) return null;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(t("pos.copied"));
    } catch {
      toast.error(t("err.clipboard"));
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <span className="flex size-7 items-center justify-center rounded-full bg-success/15 text-success">
              <CheckCircle2 className="size-4" />
            </span>
            {t("pos.receiptTitle")}
          </DialogTitle>
        </DialogHeader>

        <div className="flex items-center justify-between rounded-lg bg-muted/50 px-2.5 py-1.5 text-[10.5px] text-muted-foreground">
          <span className="inline-flex items-center gap-1 font-semibold text-success">
            <Timer className="size-3" />
            {t("pos.soldOffline", { ms: Math.round(result.elapsedMs) })}
          </span>
          <span className="tabular">{result.sale.receipt_no}</span>
        </div>

        {/* the slip -------------------------------------------------------- */}
        <div className="receipt-print max-h-[46vh] overflow-y-auto rounded-lg border bg-white p-3 font-mono text-[10.5px] leading-[1.45] text-black">
          <div className="text-center">
            <div className="text-[11.5px] font-bold uppercase tracking-tight">{business?.name}</div>
            <div>{business?.address ?? business?.district}</div>
            <div>
              {[
                business?.phone?.replace(/^\+256/, "0"),
                business?.tin ? `TIN ${business.tin}` : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </div>
          </div>
          <div className="my-1.5 border-t border-dashed border-black/40" />
          <div className="flex justify-between">
            <span>{branch?.name}</span>
            <span>{result.sale.receipt_no}</span>
          </div>
          <div className="flex justify-between">
            <span>
              {fmt.date(result.sale.sale_at)} {fmt.time(result.sale.sale_at)}
            </span>
            <span>{staff?.full_name.split(" ")[0] ?? result.sale.served_by_name}</span>
          </div>
          {result.sale.customer_name && (
            <div>
              {t("receipt.customer")}: {result.sale.customer_name}
            </div>
          )}
          <div className="my-1.5 border-t border-dashed border-black/40" />

          {result.items.map((item) => (
            <div key={item.id} className="mb-0.5">
              <div className="leading-tight">{item.product_name}</div>
              {/* A metered job says what it was — the customer can count pages
                  even though they cannot count a price off a shelf. */}
              {item.metered_note ? (
                <div className="leading-tight opacity-80">{item.metered_note}</div>
              ) : null}
              {(item.modifiers ?? []).map((modifier) => (
                <div key={modifier} className="leading-tight opacity-80">
                  · {modifier}
                </div>
              ))}
              <div className="flex justify-between">
                <span>
                  {"  "}
                  {item.quantity} x {ugxPlain(item.unit_price)}
                </span>
                <span>{ugxPlain(item.line_total)}</span>
              </div>
            </div>
          ))}

          <div className="my-1.5 border-t border-dashed border-black/40" />
          <Row label={t("common.subtotal")} value={ugxPlain(result.sale.subtotal)} />
          {(result.sale.deposit_total ?? 0) > 0 && (
            <Row label={t("deposit.cartLine")} value={ugxPlain(result.sale.deposit_total ?? 0)} />
          )}
          {result.coreTotal > 0 && (
            <Row label={t("core.cartLine")} value={ugxPlain(result.coreTotal)} />
          )}
          <Row label={t("receipt.vatIncluded")} value={ugxPlain(result.sale.tax_total)} />
          <div className="flex justify-between text-[12px] font-bold">
            <span>{t("receipt.total")}</span>
            <span>{ugxPlain(result.sale.total)}</span>
          </div>

          {result.coreEntries.map((core) => (
            <div key={core.id} className="mt-0.5 text-[10px]">
              {core.core_part_name} · {t("core.receiptDue", { date: fmt.date(core.due_date) })}
            </div>
          ))}

          {result.payments.length > 0 && (
            <>
              <div className="my-1.5 border-t border-dashed border-black/40" />
              {result.payments.map((p) => (
                <Row key={p.id} label={labels.payment(p.method)} value={ugxPlain(p.amount)} />
              ))}
              {result.change > 0 && <Row label={t("receipt.change")} value={ugxPlain(result.change)} />}
            </>
          )}
          {result.sale.balance_due > 0 && (
            <Row label={t("receipt.ebanjaBal")} value={ugxPlain(result.sale.balance_due)} />
          )}

          {result.escrow && (
            <>
              <div className="my-1.5 border-t border-dashed border-black/40" />
              <div className="font-bold">
                {t("receipt.escrowHeld")} · {result.escrow.order_ref}
              </div>
              <div>{t("receipt.escrowNote")}</div>
              <div>
                {t("receipt.buyer")}: {result.escrow.buyer_name} · {result.escrow.buyer_phone}
              </div>
              {result.escrow.courier && (
                <div>
                  {t("receipt.courier")}: {result.escrow.courier}
                </div>
              )}
            </>
          )}

          <div className="my-1.5 border-t border-dashed border-black/40" />
          <div className="text-center">
            {efris?.invoice_no ? `${t("receipt.efrisDoc")}: ${efris.invoice_no}` : t("pos.fiscalPending")}
          </div>
          <div className="mt-0.5 text-center font-bold">
            {t("pos.fiscalNo")}: {efris?.invoice_no ?? "— — —"}
          </div>
          {efris?.fiscal_code && (
            <div className="text-center font-mono text-[9px]">{efris.fiscal_code}</div>
          )}
          <div className="mt-1 text-center text-[10px]">
            {business?.settings.receipt_footer || t("receipt.thanks")}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <Button variant="outline" onClick={() => window.print()} className="gap-1.5">
            <Printer className="size-4" />
            {t("pos.print")}
          </Button>
          <Button variant="outline" onClick={copy} className="gap-1.5">
            <Copy className="size-4" />
            {t("pos.copyText")}
          </Button>
          <a
            href={whatsappLink(text, result.customer?.phone ?? null)}
            target="_blank"
            rel="noreferrer"
            className="inline-flex h-11 items-center justify-center gap-1.5 rounded-lg border border-success/40 bg-success/10 text-[13px] font-semibold text-success transition-colors hover:bg-success/15"
          >
            <MessageCircle className="size-4" />
            {t("pos.whatsapp")}
          </a>
          <Button onClick={onNewSale} className="gap-1.5">
            <Plus className="size-4" />
            {t("pos.newSale")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between">
      <span>{label}</span>
      <span>{value}</span>
    </div>
  );
}
