"use client";

/**
 * One dialog, two jobs: a delivery arriving and stock going to waste.
 *
 * They belong together because they are the same moment in a shop's day —
 * the owner is standing at the counter with a supplier's invoice in one hand
 * and a crate of broken bottles in the other. Splitting them across two screens
 * is how stock counts drift.
 */

import * as React from "react";
import { PackagePlus, Plus, Search, Skull, Trash2, TriangleAlert, Truck } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/lib/i18n/provider";
import { useSession } from "@/components/providers/session-provider";
import { ugx, ugxPlain } from "@/lib/format";
import { cn } from "@/lib/utils";
import { weightedAverageCost } from "@/lib/inventory/costing";
import { InventoryError, receiveStock, recordWastage, type WastageKind } from "@/lib/db/inventory";
import type { InventoryData, InventoryRow } from "./use-inventory-data";
import type { Product, Supplier } from "@/types/domain";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

export type MovementMode = "in" | "waste";

type RestockLine = {
  product: Product;
  quantity: number;
  unitCost: number;
  expiryDate: string | null;
};

type WasteLine = { product: Product; quantity: number };

const METHOD_ORDER = ["cash", "mtn_momo", "airtel_money"] as const;

export function StockMovementDialog({
  open,
  onOpenChange,
  data,
  initialMode = "in",
  initialProduct = null,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  data: InventoryData;
  initialMode?: MovementMode;
  initialProduct?: InventoryRow | null;
}) {
  const { t } = useI18n();
  const { staff, role, branch, business } = useSession();
  const [mode, setMode] = React.useState<MovementMode>(initialMode);
  const [query, setQuery] = React.useState("");
  const [restock, setRestock] = React.useState<RestockLine[]>([]);
  const [waste, setWaste] = React.useState<WasteLine[]>([]);
  const [supplierId, setSupplierId] = React.useState<string>("");
  const [invoice, setInvoice] = React.useState("");
  const [note, setNote] = React.useState("");
  const [paid, setPaid] = React.useState(false);
  const [method, setMethod] = React.useState<(typeof METHOD_ORDER)[number]>("cash");
  const [kind, setKind] = React.useState<WastageKind>("damaged");
  const [reason, setReason] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [reasonError, setReasonError] = React.useState(false);

  // Reset every time the sheet opens, so yesterdays invoice never lingers.
  React.useEffect(() => {
    if (!open) return;
    setMode(initialMode);
    setQuery("");
    setReasonError(false);
    setBusy(false);
    setReason("");
    setNote("");
    setInvoice("");
    setPaid(false);
    setMethod("cash");
    setKind("damaged");
    setRestock(
      initialProduct
        ? [
            {
              product: initialProduct.product,
              quantity: Math.max(1, initialProduct.reorder_level - initialProduct.quantity || 1),
              unitCost: initialProduct.avg_cost,
              expiryDate: initialProduct.expiry_date,
            },
          ]
        : [],
    );
    setWaste(
      initialProduct && initialProduct.quantity > 0
        ? [{ product: initialProduct.product, quantity: 1 }]
        : [],
    );
    setSupplierId(initialProduct?.product.supplier_id ?? "");
  }, [open, initialMode, initialProduct]);

  const rowsByProduct = React.useMemo(
    () => new Map(data.rows.map((r) => [r.product.id, r])),
    [data.rows],
  );

  const matches = React.useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q
      ? data.rows.filter(
          (r) =>
            r.product.name.toLowerCase().includes(q) ||
            r.product.sku.toLowerCase().includes(q) ||
            (r.product.barcode ?? "").toLowerCase().includes(q),
        )
      : data.rows;
    return list.slice(0, 40);
  }, [data.rows, query]);

  const addRestock = (row: InventoryRow) => {
    if (restock.some((l) => l.product.id === row.product.id)) return;
    setRestock((prev) => [
      ...prev,
      {
        product: row.product,
        quantity: Math.max(1, row.reorder_level * 2 - row.quantity || 1),
        unitCost: row.avg_cost,
        expiryDate: row.expiry_date,
      },
    ]);
    if (!supplierId && row.product.supplier_id) setSupplierId(row.product.supplier_id);
    setQuery("");
  };

  const addWaste = (row: InventoryRow) => {
    if (waste.some((l) => l.product.id === row.product.id)) return;
    setWaste((prev) => [...prev, { product: row.product, quantity: 1 }]);
    setQuery("");
  };

  const deliveryCost = restock.reduce((s, l) => s + Math.round(l.quantity) * Math.round(l.unitCost), 0);
  const wasteUnits = waste.reduce((s, l) => s + Math.round(l.quantity), 0);
  const wasteValue = waste.reduce(
    (s, l) => s + Math.round(l.quantity) * (rowsByProduct.get(l.product.id)?.avg_cost ?? l.product.cost_price),
    0,
  );

  const submitRestock = async () => {
    if (!staff || !branch || !business) return;
    if (restock.length === 0) {
      toast.error(t("inv.addProduct"));
      return;
    }
    setBusy(true);
    try {
      const result = await receiveStock({
        ctx: { business_id: business.id, branch_id: branch.id, staff, role },
        supplierId: supplierId || null,
        invoiceRef: invoice || null,
        note: note || null,
        paid,
        method,
        lines: restock,
      });
      toast.success(
        t("inv.received", { grn: result.receiptNo, units: result.itemsReceived }),
        { description: ugx(result.totalCost) },
      );
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof InventoryError ? err.message : "Could not save the delivery.");
    } finally {
      setBusy(false);
    }
  };

  const submitWaste = async () => {
    if (!staff || !branch || !business) return;
    if (waste.length === 0) {
      toast.error(t("inv.addProduct"));
      return;
    }
    if (reason.trim().length < 5) {
      setReasonError(true);
      toast.error(t("inv.reasonTooShort"));
      return;
    }
    setBusy(true);
    try {
      const result = await recordWastage({
        ctx: { business_id: business.id, branch_id: branch.id, staff, role },
        lines: waste,
        reason,
        kind,
      });
      toast.success(
        t("inv.writtenOffToast", { units: result.units, value: ugxPlain(result.writtenOffValue) }),
        { description: t("inv.wastageDesc") },
      );
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof InventoryError ? err.message : "Could not save the write-off.");
    } finally {
      setBusy(false);
    }
  };

  const suppliers: Supplier[] = data.suppliers;
  const supplier = suppliers.find((s) => s.id === supplierId) ?? null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg p-0">
        <div className="border-b px-4 pb-3 pt-4">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              {mode === "in" ? <Truck className="size-4" /> : <TriangleAlert className="size-4" />}
              {mode === "in" ? t("inv.restockTitle") : t("inv.wastageTitle")}
            </DialogTitle>
            <DialogDescription>
              {mode === "in" ? t("inv.restockDesc") : t("inv.wastageDesc")}
            </DialogDescription>
          </DialogHeader>
        </div>

        <Tabs value={mode} onValueChange={(v) => setMode(v as MovementMode)} className="px-4">
          <TabsList className="w-full">
            <TabsTrigger value="in" className="flex-1">
              <PackagePlus className="size-3.5" />
              {t("inv.receive")}
            </TabsTrigger>
            <TabsTrigger value="waste" className="flex-1">
              <Skull className="size-3.5" />
              {t("inv.wastage")}
            </TabsTrigger>
          </TabsList>

          <div className="relative mt-3">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("inv.searchProducts")}
              className="pl-9"
              inputMode="search"
            />
          </div>

          <div className="mt-2 max-h-[168px] overflow-y-auto rounded-lg border">
            {matches.length === 0 ? (
              <p className="px-3 py-4 text-center text-[12px] text-muted-foreground">{t("inv.none")}</p>
            ) : (
              <ul className="divide-y">
                {matches.map((row) => {
                  const already =
                    mode === "in"
                      ? restock.some((l) => l.product.id === row.product.id)
                      : waste.some((l) => l.product.id === row.product.id);
                  return (
                    <li key={row.product.id}>
                      <button
                        type="button"
                        disabled={already || (mode === "waste" && row.quantity <= 0)}
                        onClick={() => (mode === "in" ? addRestock(row) : addWaste(row))}
                        className={cn(
                          "flex w-full items-center gap-2.5 px-2.5 py-2 text-left transition-colors",
                          already ? "opacity-40" : "hover:bg-muted",
                        )}
                      >
                        <span className="text-base">{row.product.emoji ?? "📦"}</span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[12.5px] font-semibold">
                            {row.product.name}
                          </span>
                          <span className="block font-mono text-[9.5px] uppercase text-muted-foreground">
                            {row.product.sku} · {row.quantity} {t("inv.onHand").toLowerCase()}
                          </span>
                        </span>
                        {already ? (
                          <Badge variant="muted" size="sm">
                            ✓
                          </Badge>
                        ) : (
                          <Plus className="size-3.5 text-muted-foreground" />
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          <TabsContent value="in" className="mt-0 space-y-3">
            {restock.length > 0 && (
              <ul className="space-y-2">
                {restock.map((line) => {
                  const level = rowsByProduct.get(line.product.id);
                  const preview = weightedAverageCost({
                    quantity: level?.quantity ?? 0,
                    avgCost: level?.avg_cost ?? line.product.cost_price,
                    inQuantity: line.quantity,
                    inUnitCost: line.unitCost,
                  });
                  return (
                    <li key={line.product.id} className="rounded-lg border bg-card p-2.5">
                      <div className="flex items-start gap-2">
                        <span className="text-base">{line.product.emoji ?? "📦"}</span>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-[12.5px] font-semibold">{line.product.name}</p>
                          <p className="text-[10px] text-muted-foreground">
                            {level?.quantity ?? 0} {t("inv.onHand").toLowerCase()} ·{" "}
                            {t("inv.buying")} {ugxPlain(level?.avg_cost ?? line.product.cost_price)}
                          </p>
                        </div>
                        <button
                          type="button"
                          aria-label={t("common.remove")}
                          onClick={() => setRestock((prev) => prev.filter((l) => l.product.id !== line.product.id))}
                          className="flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                        >
                          <Trash2 className="size-3.5" />
                        </button>
                      </div>

                      <div className="mt-2 grid grid-cols-2 gap-2">
                        <label className="block">
                          <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                            {t("inv.quantity")}
                          </span>
                          <Input
                            type="number"
                            inputMode="numeric"
                            min={1}
                            value={line.quantity}
                            onChange={(e) =>
                              setRestock((prev) =>
                                prev.map((l) =>
                                  l.product.id === line.product.id
                                    ? { ...l, quantity: Number(e.target.value) }
                                    : l,
                                ),
                              )
                            }
                            className="tabular"
                          />
                        </label>
                        <label className="block">
                          <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                            {t("inv.unitCost")}
                          </span>
                          <Input
                            type="number"
                            inputMode="numeric"
                            min={0}
                            step={100}
                            value={line.unitCost}
                            onChange={(e) =>
                              setRestock((prev) =>
                                prev.map((l) =>
                                  l.product.id === line.product.id
                                    ? { ...l, unitCost: Number(e.target.value) }
                                    : l,
                                ),
                              )
                            }
                            className="tabular"
                          />
                        </label>
                      </div>

                      {line.product.expiry_tracked && (
                        <label className="mt-2 block">
                          <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                            {t("inv.expiry")}
                          </span>
                          <Input
                            type="date"
                            value={line.expiryDate ?? ""}
                            onChange={(e) =>
                              setRestock((prev) =>
                                prev.map((l) =>
                                  l.product.id === line.product.id
                                    ? { ...l, expiryDate: e.target.value || null }
                                    : l,
                                ),
                              )
                            }
                          />
                        </label>
                      )}

                      <div className="mt-2 flex items-center justify-between rounded-md bg-muted/60 px-2 py-1.5 text-[10.5px]">
                        <span className="text-muted-foreground">
                          {t("inv.buying")} {ugxPlain(level?.avg_cost ?? 0)} →{" "}
                          <span className="font-bold text-foreground">{ugxPlain(preview.avgCost)}</span>
                        </span>
                        <span className="font-semibold text-muted-foreground">{t("inv.newAvg")}</span>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}

            <div className="grid gap-2">
              <label className="block">
                <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                  {t("inv.supplier")}
                </span>
                <select
                  value={supplierId}
                  onChange={(e) => setSupplierId(e.target.value)}
                  className="h-11 w-full rounded-lg border-2 border-input bg-card px-2 text-[13px] font-medium"
                >
                  <option value="">{t("inv.noSupplier")}</option>
                  {suppliers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </label>

              <div className="grid grid-cols-2 gap-2">
                <label className="block">
                  <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                    {t("inv.invoiceRef")}
                  </span>
                  <Input
                    value={invoice}
                    onChange={(e) => setInvoice(e.target.value)}
                    placeholder={t("inv.invoicePlaceholder")}
                  />
                </label>
                <label className="block">
                  <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                    {t("inv.note")}
                  </span>
                  <Input
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    placeholder={t("inv.notePlaceholder")}
                  />
                </label>
              </div>
            </div>

            <div className="rounded-lg border p-2.5">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <Label htmlFor="paid-now" className="text-[12.5px]">
                    {t("inv.paidNow")}
                  </Label>
                  <p className="mt-0.5 text-[10.5px] leading-snug text-muted-foreground">
                    {t("inv.paidHint")}
                  </p>
                </div>
                <Switch id="paid-now" checked={paid} onCheckedChange={setPaid} />
              </div>
              {paid && (
                <div className="mt-2 flex gap-1.5">
                  {METHOD_ORDER.map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setMethod(m)}
                      className={cn(
                        "h-9 flex-1 rounded-md border text-[10.5px] font-bold uppercase tracking-wide transition-colors",
                        method === m ? "border-foreground bg-foreground text-background" : "bg-card",
                      )}
                    >
                      {m === "cash" ? "Cash" : m === "mtn_momo" ? "MTN" : "Airtel"}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </TabsContent>

          <TabsContent value="waste" className="mt-0 space-y-3">
            {waste.length > 0 && (
              <ul className="space-y-2">
                {waste.map((line) => {
                  const level = rowsByProduct.get(line.product.id);
                  return (
                    <li key={line.product.id} className="flex items-center gap-2 rounded-lg border bg-card p-2">
                      <span className="text-base">{line.product.emoji ?? "📦"}</span>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[12.5px] font-semibold">{line.product.name}</p>
                        <p className="text-[10px] text-muted-foreground">
                          {level?.quantity ?? 0} {t("inv.onHand").toLowerCase()} ·{" "}
                          {ugxPlain(level?.avg_cost ?? 0)} {t("inv.buying").toLowerCase()}
                        </p>
                      </div>
                      <Input
                        type="number"
                        inputMode="numeric"
                        min={1}
                        max={level?.quantity ?? 1}
                        value={line.quantity}
                        onChange={(e) =>
                          setWaste((prev) =>
                            prev.map((l) =>
                              l.product.id === line.product.id
                                ? { ...l, quantity: Number(e.target.value) }
                                : l,
                            ),
                          )
                        }
                        className="h-10 w-16 shrink-0 text-center tabular"
                      />
                      <button
                        type="button"
                        aria-label={t("common.remove")}
                        onClick={() => setWaste((prev) => prev.filter((l) => l.product.id !== line.product.id))}
                        className="flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}

            <div>
              <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                {t("inv.whatHappened")}
              </span>
              <div className="flex gap-1.5">
                {(
                  [
                    ["damaged", t("inv.kindDamaged")],
                    ["expired", t("inv.kindExpired")],
                    ["lost", t("inv.kindLost")],
                  ] as [WastageKind, string][]
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    onClick={() => setKind(value)}
                    aria-pressed={kind === value}
                    className={cn(
                      "h-10 flex-1 rounded-lg border text-[11.5px] font-semibold transition-colors",
                      kind === value ? "border-foreground bg-foreground text-background" : "bg-card",
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <label className="block">
              <span className="mb-1 flex items-center gap-1 text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                {t("inv.reason")}
                <span className="text-destructive">*</span>
              </span>
              <textarea
                value={reason}
                onChange={(e) => {
                  setReason(e.target.value);
                  if (e.target.value.trim().length >= 5) setReasonError(false);
                }}
                rows={3}
                placeholder={t("inv.reasonPlaceholder")}
                className={cn(
                  "w-full rounded-lg border-2 bg-card px-3 py-2 text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                  reasonError ? "border-destructive" : "border-input",
                )}
              />
              <span className="mt-1 block text-[10px] text-muted-foreground">
                {reasonError ? (
                  <span className="font-semibold text-destructive">{t("inv.reasonTooShort")}</span>
                ) : (
                  t("inv.wastageDesc")
                )}
              </span>
            </label>
          </TabsContent>
        </Tabs>

        <div className="sticky bottom-0 mt-1 flex items-center gap-2 border-t bg-card px-4 py-3">
          <div className="min-w-0 flex-1">
            <p className="text-[9.5px] font-bold uppercase tracking-wide text-muted-foreground">
              {mode === "in" ? t("inv.deliveryCost") : t("inv.writtenOff")}
            </p>
            <p className="font-display text-[16px] font-bold tabular">
              {ugx(mode === "in" ? deliveryCost : wasteValue)}
            </p>
            {mode === "in" && supplier && (
              <p className="truncate text-[10px] text-muted-foreground">
                {supplier.contact_name} · {supplier.terms}
              </p>
            )}
            {mode === "waste" && wasteUnits > 0 && (
              <p className="text-[10px] text-muted-foreground">
                {wasteUnits} {t("inv.unitsOnHand").split(" ")[0]}
              </p>
            )}
          </div>
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            className="hidden sm:inline-flex"
          >
            {t("common.cancel")}
          </Button>
          <Button
            onClick={mode === "in" ? submitRestock : submitWaste}
            disabled={busy || (mode === "in" ? restock.length === 0 : waste.length === 0)}
            className="gap-1.5"
          >
            {mode === "in" ? <Truck className="size-4" /> : <TriangleAlert className="size-4" />}
            {mode === "in" ? t("inv.saveDelivery") : t("inv.recordWastage")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
