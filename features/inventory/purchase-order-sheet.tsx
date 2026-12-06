"use client";

/**
 * Supplier ordering without a supplier portal.
 *
 * The owner ticks what is running low, the sheet composes the exact message the
 * wholesaler will read, and it leaves by WhatsApp or the *284# gateway. Both
 * paths write the same purchase order, so the PO book does not care how it was
 * sent — and a phone with no data can still order.
 */

import * as React from "react";
import {
  Check,
  ClipboardCopy,
  MessageCircle,
  PackageSearch,
  PhoneCall,
  Send,
  Truck,
} from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/lib/i18n/provider";
import { useSession } from "@/components/providers/session-provider";
import { ugx, ugxPlain } from "@/lib/format";
import { cn } from "@/lib/utils";
import { suggestedOrderQuantity, unitLabel } from "@/lib/inventory/costing";
import {
  buildPurchaseOrderMessage,
  nextPoNo,
  supplierContactLine,
  whatsappHref,
} from "@/lib/inventory/purchase-order";
import { createPurchaseOrder, InventoryError } from "@/lib/db/inventory";
import type { InventoryData, InventoryRow } from "./use-inventory-data";
import type { PurchaseOrderChannel, PurchaseOrderItem } from "@/types/domain";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { UssdDialog } from "./ussd-dialog";

export function PurchaseOrderSheet({
  open,
  onOpenChange,
  data,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  data: InventoryData;
}) {
  const { t } = useI18n();
  const { staff, role, branch, business, requirePermission } = useSession();
  const [supplierId, setSupplierId] = React.useState<string>("");
  const [picked, setPicked] = React.useState<Record<string, number>>({});
  const [note, setNote] = React.useState("");
  const [ussdOpen, setUssdOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);

  const lowRows = React.useMemo(() => data.rows.filter((r) => r.status !== "ok"), [data.rows]);

  const groups = React.useMemo(() => {
    const map = new Map<string, InventoryRow[]>();
    for (const row of lowRows) {
      const key = row.product.supplier_id ?? "none";
      map.set(key, [...(map.get(key) ?? []), row]);
    }
    return [...map.entries()]
      .map(([id, rows]) => ({
        id,
        rows,
        supplier: data.supplierById.get(id) ?? null,
      }))
      .sort((a, b) => b.rows.length - a.rows.length);
  }, [lowRows, data.supplierById]);

  // Default to the wholesaler who supplies most of the empty shelves.
  React.useEffect(() => {
    if (!open) return;
    const first = groups[0];
    if (!first) {
      setSupplierId("");
      setPicked({});
      return;
    }
    setSupplierId((current) => (current && groups.some((g) => g.id === current) ? current : first.id));
  }, [open, groups]);

  const activeGroup = groups.find((g) => g.id === supplierId) ?? null;
  const supplier = activeGroup?.supplier ?? null;

  React.useEffect(() => {
    if (!activeGroup) {
      setPicked({});
      return;
    }
    setPicked(
      Object.fromEntries(
        activeGroup.rows.map((row) => [row.product.id, suggestedOrderQuantity(row.quantity, row.reorder_level)]),
      ),
    );
  }, [activeGroup]);

  const items: PurchaseOrderItem[] = (activeGroup?.rows ?? [])
    .filter((row) => picked[row.product.id] !== undefined)
    .map((row) => ({
      product_id: row.product.id,
      name: row.product.name,
      sku: row.product.sku,
      unit: row.product.unit,
      quantity: Math.max(0, Math.round(picked[row.product.id] ?? 0)),
      unit_cost: row.avg_cost,
    }))
    .filter((item) => item.quantity > 0);

  const total = items.reduce((s, i) => s + i.quantity * i.unit_cost, 0);
  const poNo = React.useMemo(() => nextPoNo(data.orders), [data.orders]);

  const message = React.useMemo(() => {
    if (!supplier) return "";
    return buildPurchaseOrderMessage({
      poNo,
      businessName: business?.name ?? "Hax shop",
      branchName: branch?.name ?? "",
      supplier,
      items,
      note,
    });
  }, [poNo, business?.name, branch?.name, supplier, items, note]);

  const reset = () => {
    setNote("");
    setBusy(false);
  };

  const persist = async (channel: PurchaseOrderChannel) => {
    if (!staff || !branch || !business || !supplier) return null;
    if (!requirePermission("supplier.order")) return null;
    if (items.length === 0) {
      toast.error(t("inv.nothingLow"));
      return null;
    }
    try {
      return await createPurchaseOrder({
        ctx: { business_id: business.id, branch_id: branch.id, staff, role },
        supplier,
        items,
        channel,
        message,
        poNo,
        note: note || null,
      });
    } catch (err) {
      toast.error(err instanceof InventoryError ? err.message : "Could not save the order.");
      return null;
    }
  };

  /**
   * WhatsApp is a real anchor, not window.open(): the browser must treat it as
   * a user gesture or the popup blocker eats the order. The PO is written on
   * the same click, so what the supplier reads is exactly what the book holds.
   */
  const sendWhatsApp = () => {
    if (!supplier) return;
    void persist("whatsapp").then((order) => {
      if (!order) return;
      toast.success(`${order.po_no} → ${supplier.name}`, { description: t("inv.sendWhatsapp") });
      reset();
      onOpenChange(false);
    });
  };

  const saveDraft = async () => {
    setBusy(true);
    const order = await persist("manual");
    setBusy(false);
    if (!order) return;
    toast.success(t("inv.savedDraft"), { description: `${order.po_no} · ${ugx(order.total)}` });
    reset();
    onOpenChange(false);
  };

  const copyMessage = async () => {
    try {
      await navigator.clipboard.writeText(message);
      toast.success(t("inv.copyMessage"));
    } catch {
      toast.error("Clipboard is blocked on this browser.");
    }
  };

  const onUssdSent = React.useCallback(async () => {
    if (!staff || !branch || !business || !supplier) return;
    await createPurchaseOrder({
      ctx: { business_id: business.id, branch_id: branch.id, staff, role },
      supplier,
      items,
      channel: "ussd",
      message,
      poNo,
      note: note || null,
    });
    toast.success(t("inv.ussdSent", { po: poNo, supplier: supplier.name }));
    reset();
    onOpenChange(false);
  }, [staff, branch, business, supplier, items, message, poNo, note, role, t, onOpenChange]);

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-w-lg p-0">
          <div className="border-b px-4 pb-3 pt-4">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <Truck className="size-4" />
                {t("inv.orderTitle")}
              </DialogTitle>
              <DialogDescription>{t("inv.orderDesc")}</DialogDescription>
            </DialogHeader>
          </div>

          {groups.length === 0 ? (
            <div className="px-4 py-10 text-center">
              <PackageSearch className="mx-auto size-8 text-muted-foreground" />
              <p className="mt-2 text-[13px] font-semibold">{t("inv.nothingLow")}</p>
              <p className="text-[11px] text-muted-foreground">{t("inv.nothingLowHint")}</p>
            </div>
          ) : (
            <div className="max-h-[62dvh] space-y-3 overflow-y-auto px-4 py-3">
              {/* supplier picker */}
              <div className="flex gap-1.5 overflow-x-auto pb-0.5 no-scrollbar">
                {groups.map((group) => (
                  <button
                    key={group.id}
                    type="button"
                    onClick={() => setSupplierId(group.id)}
                    aria-pressed={supplierId === group.id}
                    className={cn(
                      "shrink-0 rounded-lg border px-2.5 py-1.5 text-left transition-colors",
                      supplierId === group.id
                        ? "border-foreground bg-foreground text-background"
                        : "bg-card hover:border-foreground/25",
                    )}
                  >
                    <span className="block max-w-[150px] truncate text-[11.5px] font-bold">
                      {group.supplier?.name ?? t("inv.noSupplier")}
                    </span>
                    <span
                      className={cn(
                        "block text-[9.5px] font-semibold uppercase tracking-wide",
                        supplierId === group.id ? "opacity-70" : "text-muted-foreground",
                      )}
                    >
                      {group.rows.length} {t("inv.ordersToday")}
                    </span>
                  </button>
                ))}
              </div>

              {supplier && (
                <div className="flex items-center justify-between rounded-lg bg-muted/60 px-2.5 py-1.5">
                  <span className="min-w-0 truncate text-[11px] font-semibold">
                    {supplierContactLine(supplier)}
                  </span>
                  <Badge variant="muted" size="sm">
                    {supplier.terms}
                  </Badge>
                </div>
              )}

              {/* items */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                    {t("inv.lowStockAtBranch")}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setPicked((prev) => {
                        if (!activeGroup) return prev;
                        const allOn = activeGroup.rows.every((r) => prev[r.product.id] !== undefined);
                        return allOn
                          ? {}
                          : Object.fromEntries(
                              activeGroup.rows.map((r) => [
                                r.product.id,
                                prev[r.product.id] ??
                                  suggestedOrderQuantity(r.quantity, r.reorder_level),
                              ]),
                            );
                      })
                    }
                    className="text-[10px] font-bold uppercase tracking-wide text-info hover:underline"
                  >
                    {t("inv.selectAll")}
                  </button>
                </div>

                {(activeGroup?.rows ?? []).map((row) => {
                  const on = picked[row.product.id] !== undefined;
                  const suggested = suggestedOrderQuantity(row.quantity, row.reorder_level);
                  return (
                    <div
                      key={row.product.id}
                      className={cn(
                        "flex items-center gap-2 rounded-lg border p-2 transition-colors",
                        on ? "border-foreground/25 bg-card" : "bg-muted/40 opacity-70",
                      )}
                    >
                      <button
                        type="button"
                        aria-pressed={on}
                        onClick={() =>
                          setPicked((prev) => {
                            const next = { ...prev };
                            if (on) delete next[row.product.id];
                            else next[row.product.id] = suggested;
                            return next;
                          })
                        }
                        className={cn(
                          "flex size-7 shrink-0 items-center justify-center rounded-md border-2",
                          on ? "border-success bg-success text-white" : "border-input bg-card",
                        )}
                      >
                        {on && <Check className="size-3.5" />}
                      </button>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[12px] font-semibold leading-tight">{row.product.name}</p>
                        <p className="text-[9.5px] text-muted-foreground">
                          {row.quantity} left · {t("inv.reorderAt", { count: row.reorder_level })} ·{" "}
                          {t("inv.suggested", { count: suggested })}
                        </p>
                      </div>
                      <Input
                        type="number"
                        inputMode="numeric"
                        min={0}
                        value={on ? picked[row.product.id] : ""}
                        disabled={!on}
                        onChange={(e) =>
                          setPicked((prev) => ({ ...prev, [row.product.id]: Number(e.target.value) }))
                        }
                        placeholder={String(suggested)}
                        className="h-9 w-16 shrink-0 text-center text-[12px] tabular"
                      />
                      <span className="w-8 shrink-0 text-[9px] uppercase text-muted-foreground">
                        {unitLabel(1, row.product.unit).split(" ")[1]}
                      </span>
                    </div>
                  );
                })}
              </div>

              {/* message preview */}
              <div>
                <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                  {t("inv.preview")}
                </span>
                <pre className="max-h-40 overflow-y-auto whitespace-pre-wrap rounded-lg border bg-muted/40 p-2.5 font-mono text-[10.5px] leading-relaxed">
{message || "—"}
                </pre>
              </div>

              <Input
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder={t("inv.notePlaceholder")}
                className="h-10 text-[12px]"
              />
            </div>
          )}

          {groups.length > 0 && (
            <div className="sticky bottom-0 border-t bg-card px-4 py-3">
              <div className="mb-2 flex items-end justify-between">
                <div>
                  <p className="text-[9.5px] font-bold uppercase tracking-wide text-muted-foreground">
                    {t("inv.orderTotal")}
                  </p>
                  <p className="font-display text-[17px] font-bold tabular">{ugx(total)}</p>
                </div>
                <p className="text-[10px] text-muted-foreground">
                  {items.length} · {poNo}
                </p>
              </div>
              <div className="flex gap-1.5">
                <a
                  href={supplier ? whatsappHref(supplier.phone, message) : "#"}
                  target="_blank"
                  rel="noreferrer"
                  onClick={(e) => {
                    if (!supplier || items.length === 0) {
                      e.preventDefault();
                      return;
                    }
                    sendWhatsApp();
                  }}
                  aria-disabled={busy || items.length === 0}
                  className={cn(
                    "inline-flex h-11 flex-1 items-center justify-center gap-1.5 rounded-lg bg-brand text-[13px] font-semibold text-brand-foreground shadow-sm transition-[filter] hover:brightness-[0.96]",
                    (busy || items.length === 0) && "pointer-events-none opacity-50",
                  )}
                >
                  <MessageCircle className="size-4" />
                  {t("inv.sendWhatsapp")}
                </a>
                <Button
                  variant="outline"
                  onClick={() => setUssdOpen(true)}
                  disabled={busy || items.length === 0}
                  className="gap-1.5"
                >
                  <PhoneCall className="size-4" />
                  <span className="hidden sm:inline">{t("inv.sendUssd")}</span>
                  <span className="sm:hidden">USSD</span>
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={t("inv.copyMessage")}
                  onClick={copyMessage}
                  disabled={!message}
                >
                  <ClipboardCopy className="size-4" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={t("inv.savedDraft")}
                  onClick={saveDraft}
                  disabled={busy || items.length === 0}
                >
                  <Send className="size-4" />
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <UssdDialog
        open={ussdOpen}
        onOpenChange={setUssdOpen}
        order={{ poNo, supplierName: supplier?.name ?? "", itemCount: items.length, total }}
        onSent={onUssdSent}
      />
    </>
  );
}
