"use client";

/**
 * Bulk stock intake — "the lorry has arrived, what do I type?".
 *
 * The owner receives goods the way the delivery actually comes: five cartons of
 * a hundred, three sacks of fifty kilos, one crate of twelve. They pick the
 * package from the product's own ladder, so the app — not the owner — does the
 * multiplication into base units, and the shelf never ends up holding a number
 * nobody can explain.
 *
 * Three rules this screen enforces, in the order they bite:
 *
 *  1. **A delivery has a supplier.** No supplier, no delivery: a stock number
 *     with nobody to call about it is how a shop stops keeping records.
 *  2. **The invoice total is the truth.** The owner types the number at the
 *     bottom of the delivery note; if the lines disagree, one press spreads the
 *     difference so the batches add up to the money that left the drawer.
 *  3. **Expiry is not optional where the category tracks it.** A pharmacy, an
 *     agrovet or a milk crate cannot be received without a date, and the field
 *     says so before the save button is reached.
 */

import * as React from "react";
import { PackagePlus, Plus, Search, Trash2, TriangleAlert, Truck, UserPlus } from "lucide-react";
import { toast } from "sonner";
import { platformErrorText } from "@/lib/platform/messages";
import { useI18n } from "@/lib/i18n/provider";
import { useSession } from "@/components/providers/session-provider";
import { useFeature } from "@/lib/hooks/use-features";
import { ugx, ugxExact, ugxPlain } from "@/lib/format";
import { cn } from "@/lib/utils";
import { COST_SCALE, calculateWeightedCost } from "@/lib/inventory/units";
import { intakeMath, reconcileLineCosts } from "@/lib/inventory/intake";
import { CatalogError, createSupplier, saveProductPack } from "@/lib/db/catalog";
import { InventoryError } from "@/lib/db/inventory";
import { PayablesError, receiveDelivery } from "@/lib/db/purchasing";
import type { TransportBasis } from "@/lib/inventory/landed";
import type { Product, ProductSellingUnit } from "@/types/domain";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { NumericInput } from "@/components/ui/numeric-input";
import { BarcodeScanButton } from "@/components/shared/barcode-scanner";
import { findSaleMatch } from "@/lib/inventory/barcode";
import { isPreparedDish, isReceivableItem, receivesInPacks } from "@/lib/menu/kitchen";
import { Switch } from "@/components/ui/switch";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { InventoryData, InventoryRow } from "./use-inventory-data";
import {
  PackEditor,
  packError,
  packFromUnit,
  packPieces,
  productPacksOf,
  type PackValue,
} from "./pack-editor";

type Line = {
  key: string;
  product: Product;
  /** The ladder row this pack matches, when the product already sells it. */
  unit: ProductSellingUnit | null;
  /**
   * The pack as the delivery actually arrived — preset or hand-edited. This is
   * the source of truth for the multiplication; `unit` only supplies the retail
   * price (and the id `receiveDelivery` needs once the pack is on the ladder).
   */
  pack: PackValue;
  quantity: number;
  /** What the whole line cost on the invoice, in UGX. */
  lineCost: number;
  expiryDate: string;
  batchNumber: string;
};

const newKey = () => `l_${Math.random().toString(36).slice(2, 9)}`;
// Paying a supplier from the counter: the note, the two wallets, or a bank slip
// when the depot banks with Absa/Stanbic.
const METHOD_ORDER = ["cash", "mtn_momo", "airtel_money", "bank_transfer"] as const;

export function IntakeSheet({
  open,
  onOpenChange,
  data,
  initialProduct = null,
  onAddToCatalogue,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  data: InventoryData;
  initialProduct?: InventoryRow | null;
  /**
   * A barcode on the lorry that the catalogue does not have yet. The parent opens
   * Add Product **over** this sheet, so the invoice being typed is not thrown
   * away by a stray bottle of a new brand.
   */
  onAddToCatalogue?: (barcode: string) => void;
}) {
  const { t } = useI18n();
  const { staff, role, business, branch, requirePermission } = useSession();

  const [query, setQuery] = React.useState("");
  const [lines, setLines] = React.useState<Line[]>([]);
  const [supplierId, setSupplierId] = React.useState("");
  const [invoice, setInvoice] = React.useState("");
  const [note, setNote] = React.useState("");
  const [invoiceTotal, setInvoiceTotal] = React.useState("");
  const [paid, setPaid] = React.useState(false);
  /**
   * Did this supplier charge VAT? Off by default. A shop may reclaim input tax
   * only where it holds the document, so this is a decision the owner makes per
   * delivery — never something the app infers from the total.
   */
  const [vatCharged, setVatCharged] = React.useState(false);
  // Transport is part of what the goods cost, so it is asked for on the delivery
  // itself — not added later as an expense nobody ties back to these batches.
  const [transport, setTransport] = React.useState("");
  const [transportBasis, setTransportBasis] = React.useState<TransportBasis>("value");
  const [termsDays, setTermsDays] = React.useState("14");
  const [method, setMethod] = React.useState<(typeof METHOD_ORDER)[number]>("cash");
  const [busy, setBusy] = React.useState(false);
  const [newSupplierOpen, setNewSupplierOpen] = React.useState(false);
  const [supplierName, setSupplierName] = React.useState("");
  const [supplierPhone, setSupplierPhone] = React.useState("");
  const [supplierBusy, setSupplierBusy] = React.useState(false);

  const unitsFor = React.useCallback(
    (productId: string) =>
      (data.unitsByProduct.get(productId) ?? []).filter((u) => u.is_active),
    [data.unitsByProduct],
  );

  const defaultUnit = React.useCallback(
    (productId: string) => {
      const list = unitsFor(productId);
      return list.find((u) => u.is_default_sale_unit) ?? list[0] ?? null;
    },
    [unitsFor],
  );

  /**
   * A sensible starting line cost: the pieces in *this* pack at today's average.
   *
   * Pieces, not the ladder row — the owner may have changed a carton of 100 into
   * a carton of 24, and the suggested invoice figure has to follow the number on
   * the screen or the batch cost is wrong on arrival.
   */
  const suggestedLineCost = React.useCallback(
    (productId: string, pieces: number, quantity: number) => {
      const level = data.rows.find((r) => r.product.id === productId);
      const perBase = level?.avg_cost ?? 0;
      return Math.max(0, Math.round(perBase * Math.max(1, pieces) * Math.max(1, quantity)));
    },
    [data.rows],
  );

  /** The ladder row a pack matches, so an existing size is reused, never doubled. */
  const unitForPack = React.useCallback(
    (productId: string, pack: PackValue): ProductSellingUnit | null => {
      const pieces = packPieces(pack);
      if (pieces < 1) return null;
      const list = unitsFor(productId);
      const same = list.filter((u) => u.base_unit_multiplier === pieces);
      const label = pack.label.trim().toLowerCase();
      return (
        same.find((u) => u.unit_name.trim().toLowerCase() === label || u.unit_name.trim().toLowerCase().startsWith(label)) ??
        same[0] ??
        null
      );
    },
    [unitsFor],
  );

  /** A fresh line, with the product's default pack already in the editor. */
  const lineFor = React.useCallback(
    (product: Product, quantity: number): Line => {
      const unit = defaultUnit(product.id);
      const pack = unit ? packFromUnit(unit) : { code: "single", label: "Single Piece", pieces: "1" };
      return {
        key: newKey(),
        product,
        unit,
        pack,
        quantity,
        lineCost: suggestedLineCost(product.id, packPieces(pack), quantity),
        expiryDate: "",
        batchNumber: "",
      };
    },
    [defaultUnit, suggestedLineCost],
  );

  React.useEffect(() => {
    if (!open) return;
    setQuery("");
    setInvoice("");
    setNote("");
    setInvoiceTotal("");
    setPaid(false);
    setVatCharged(false);
    setMethod("cash");
    setBusy(false);
    setNewSupplierOpen(false);
    setSupplierName("");
    setSupplierPhone("");
    if (initialProduct) {
      const quantity = Math.max(1, initialProduct.reorder_level * 2 - initialProduct.quantity || 1);
      setLines([lineFor(initialProduct.product, quantity)]);
      setSupplierId(initialProduct.product.supplier_id ?? "");
    } else {
      setLines([]);
      setSupplierId("");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialProduct]);

  const rowsByProduct = React.useMemo(
    () => new Map(data.rows.map((r) => [r.product.id, r])),
    [data.rows],
  );

  /**
   * What may arrive on a lorry.
   *
   * A prepared dish never can: there is no carton of "Chicken plate × 24" on any
   * supplier invoice, and offering one is how a kitchen ends up tracking plates
   * as if they were tins. Raw stock and sealed drinks are the two things that do
   * arrive, so those are the only two the search offers.
   */
  const receivable = React.useMemo(
    () => data.rows.filter((row) => isReceivableItem(row.product)),
    [data.rows],
  );

  const matches = React.useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q
      ? receivable.filter(
          (r) =>
            r.product.name.toLowerCase().includes(q) ||
            r.product.sku.toLowerCase().includes(q) ||
            (r.product.barcode ?? "").toLowerCase().includes(q),
        )
      : receivable;
    return list.filter((r) => !lines.some((l) => l.product.id === r.product.id)).slice(0, 30);
  }, [receivable, query, lines]);

  /**
   * A dish typed into Receive Stock is not a mistake to hide behind "no results".
   * The owner is asking the right question in the wrong room, so the sheet says
   * where the answer lives — and how to take the dish off the menu instead.
   */
  const dishHit = React.useMemo(() => {
    const q = query.trim().toLowerCase();
    if (q.length < 2) return null;
    return (
      data.rows.find(
        (row) =>
          isPreparedDish(row.product) &&
          (row.product.name.toLowerCase().includes(q) || row.product.sku.toLowerCase().includes(q)),
      ) ?? null
    );
  }, [data.rows, query]);

  const addLine = (row: InventoryRow) => {
    setLines((prev) => [...prev, lineFor(row.product, 1)]);
    if (!supplierId && row.product.supplier_id) setSupplierId(row.product.supplier_id);
    setQuery("");
  };

  /**
   * One beep, one line. A delivery is a row of items on a shelf, not one product:
   * scanning the same carton twice bumps the count instead of adding a second
   * line, and scanning something new adds it — the invoice total re-prices itself
   * from the ladder as it goes.
   */
  const scanIntoDelivery = (code: string) => {
    const scannable: Array<
      Product & { units: ProductSellingUnit[]; sell_unit: ProductSellingUnit | null }
    > = data.rows.map((row) => {
      const units = (data.unitsByProduct.get(row.product.id) ?? []).filter((u) => u.is_active);
      return {
        ...row.product,
        units,
        sell_unit: units.find((u) => u.is_default_sale_unit) ?? units[0] ?? null,
      };
    });
    const dish = data.rows.find(
      (row) => isPreparedDish(row.product) && (row.product.barcode ?? "").toLowerCase() === code.trim().toLowerCase(),
    );
    if (dish) {
      toast.error(t("inv.receiveDishTitle"), { description: t("inv.receiveDishNote") });
      return false;
    }
    const hit = findSaleMatch<
      Product & { units: ProductSellingUnit[]; sell_unit: ProductSellingUnit | null },
      ProductSellingUnit
    >(scannable, code);
    if (!hit) {
      toast.error(t("scan.notFound"), {
        description: code,
        action: onAddToCatalogue
          ? { label: t("scan.addToStock"), onClick: () => onAddToCatalogue(code) }
          : undefined,
      });
      return false;
    }
    setLines((prev) => {
      const existing = prev.find((line) => line.product.id === hit.product.id);
      if (existing) {
        return prev.map((line) =>
          line.key === existing.key ? { ...line, quantity: line.quantity + 1 } : line,
        );
      }
      const row = data.rows.find((r) => r.product.id === hit.product.id);
      if (!row) return prev;
      const line = lineFor(row.product, 1);
      return [...prev, { ...line, unit: hit.unit ?? line.unit }];
    });
    if (!supplierId && hit.product.supplier_id) setSupplierId(hit.product.supplier_id);
    toast.success(`+1 · ${hit.product.name}`, { description: hit.unit?.unit_name ?? code });
    return true;
  };

  const patch = (key: string, next: Partial<Line>) => {
    setLines((prev) =>
      prev.map((line) => {
        if (line.key !== key) return line;
        const merged = { ...line, ...next };
        // Changing the pack re-prices the line: five cartons of 24 are not five
        // cartons of 100. Same for a new ladder row.
        const was = packPieces(line.pack);
        const now = packPieces(merged.pack);
        if (now > 0 && (now !== was || (next.unit && next.unit.id !== line.unit?.id))) {
          merged.lineCost = suggestedLineCost(merged.product.id, now, merged.quantity);
        }
        // The line cost is never scaled silently while the owner types a
        // quantity: five sacks for the price of one would be a quiet gift.
        return merged;
      }),
    );
  };

  /** Pick a preset or edit the pieces — the ladder row follows the pack. */
  const setPack = (key: string, pack: PackValue) => {
    const line = lines.find((l) => l.key === key);
    if (!line) return;
    patch(key, { pack, unit: unitForPack(line.product.id, pack) });
  };

  const maths = React.useMemo(
    () =>
      lines.map((line) => ({
        line,
        math: intakeMath({
          quantity: line.quantity,
          // The pack in the editor, not the ladder row: a carton edited from 100
          // to 24 must land 24 pieces a carton on the shelf.
          multiplier: Math.max(1, packPieces(line.pack) || line.unit?.base_unit_multiplier || 1),
          lineCost: line.lineCost,
          retailPrice: line.unit?.retail_price ?? null,
        }),
      })),
    [lines],
  );

  const lineSum = maths.reduce((sum, m) => sum + Math.round(m.line.lineCost), 0);
  const totalUnits = maths.reduce((sum, m) => sum + m.math.baseQty, 0);
  const invoiceValue = Number(invoiceTotal) > 0 ? Math.round(Number(invoiceTotal)) : lineSum;
  const difference = invoiceValue - lineSum;

  // Expiry is a feature: a shop that never records dates is neither blocked by
  // a missing one nor shown two columns it will not fill.
  const expiryOn = useFeature("expiry_tracking");
  const missingExpiry = expiryOn && lines.some((l) => l.product.expiry_tracked && !l.expiryDate);

  const spread = () => {
    if (lines.length === 0) return;
    const { costs } = reconcileLineCosts(
      lines.map((l) => l.lineCost),
      invoiceValue,
    );
    setLines((prev) => prev.map((line, i) => ({ ...line, lineCost: costs[i] })));
    toast.info(t("inv.spreadDone", { amount: ugxPlain(invoiceValue) }));
  };

  const saveSupplier = async () => {
    if (!staff || !business || !branch) return;
    setSupplierBusy(true);
    try {
      const supplier = await createSupplier({
        ctx: { business_id: business.id, branch_id: branch.id, staff, role },
        name: supplierName,
        phone: supplierPhone,
      });
      setSupplierId(supplier.id);
      setNewSupplierOpen(false);
      setSupplierName("");
      setSupplierPhone("");
      toast.success(t("inv.supplierAdded", { name: supplier.name }));
    } catch (err) {
      toast.error(platformErrorText(err, t) ?? (err instanceof CatalogError ? err.message : t("err.generic")));
    } finally {
      setSupplierBusy(false);
    }
  };

  const submit = async () => {
    if (!staff || !branch || !business) return;
    if (!requirePermission("stock.adjust")) return;
    if (lines.length === 0) {
      toast.error(t("inv.addProduct"));
      return;
    }
    if (!supplierId) {
      toast.error(t("inv.supplierRequired"));
      return;
    }
    if (missingExpiry) {
      toast.error(t("inv.expiryRequiredLine"));
      return;
    }
    // A pack with no pieces would receive nothing and cost everything.
    const badPack = lines.find((l) => packError(l.pack));
    if (badPack) {
      toast.error(t("pack.bad"), { description: badPack.product.name });
      return;
    }
    setBusy(true);
    try {
      const ctx = { business_id: business.id, branch_id: branch.id, staff, role };
      /**
       * A pack the product does not sell yet is saved on **its own** ladder
       * before the delivery lands, so the till can sell the 24-cartons
       * tomorrow and the next restock of this item offers them without the
       * owner re-typing anything. Other products never move.
       */
      const savedUnits = new Map<string, ProductSellingUnit>();
      for (const line of lines) {
        const pieces = packPieces(line.pack);
        if (line.unit && line.unit.base_unit_multiplier === pieces) continue;
        const unit = await saveProductPack({
          ctx,
          productId: line.product.id,
          label: line.pack.label,
          pieces,
        });
        savedUnits.set(line.key, unit);
      }

      const result = await receiveDelivery({
        ctx,
        supplierId,
        invoiceNo: invoice || null,
        note: note || null,
        transportCost: Math.max(0, Math.round(Number(transport.replace(/[^\d]/g, "")) || 0)),
        transportBasis,
        termsDays: paid ? null : Number(termsDays) || null,
        paid,
        method,
        vatCharged,
        lines: lines.map((line) => ({
          product: line.product,
          quantity: Math.max(1, Math.round(line.quantity)),
          // The pack just saved wins; otherwise the row the editor matched.
          unit: savedUnits.get(line.key) ?? line.unit,
          unitCost:
            line.quantity > 0 ? Math.round(line.lineCost / Math.max(1, line.quantity)) : line.lineCost,
          // The whole line's money, so the batch cost ties to the invoice.
          lineTotal: Math.round(line.lineCost),
          expiryDate: line.expiryDate || null,
          batchNumber: line.batchNumber.trim() || null,
        })),
      });
      toast.success(t("inv.intakeSaved", { grn: result.receiptNo, units: result.itemsReceived }), {
        description: `${ugx(result.total)} · ${
          paid ? t("inv.intakeSavedHint") : t("inv.savedOnAccount", { days: Number(termsDays) || 0 })
        }`,
      });
      onOpenChange(false);
    } catch (err) {
      toast.error(
        platformErrorText(err, t) ??
          (err instanceof InventoryError || err instanceof CatalogError ? err.message : t("err.delivery")),
      );
    } finally {
      setBusy(false);
    }
  };

  const supplier = data.suppliers.find((s) => s.id === supplierId) ?? null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl p-0">
        <div className="border-b px-4 pb-3 pt-4">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Truck className="size-4" />
              {t("inv.intakeTitle")}
            </DialogTitle>
            <DialogDescription>{t("inv.intakeDesc")}</DialogDescription>
          </DialogHeader>
        </div>

        <div className="space-y-3 px-4 py-3">
          {/* supplier -------------------------------------------------- */}
          <div className="grid gap-2 sm:grid-cols-2">
            <div>
              <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                {t("inv.supplier")} <span className="text-destructive">*</span>
              </span>
              <div className="flex gap-1.5">
                <select
                  value={supplierId}
                  onChange={(e) => setSupplierId(e.target.value)}
                  className={cn(
                    "h-11 min-w-0 flex-1 rounded-lg border bg-card px-2 text-[13px] font-medium",
                    supplierId ? "border-input" : "border-destructive/60",
                  )}
                >
                  <option value="">{t("inv.pickSupplier")}</option>
                  {data.suppliers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setNewSupplierOpen((v) => !v)}
                  aria-label={t("inv.newSupplier")}
                  className="size-11 shrink-0 px-0"
                >
                  <UserPlus className="size-4" />
                </Button>
              </div>
            </div>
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
          </div>

          {newSupplierOpen && (
            <div className="rounded-lg border border-dashed p-2.5">
              <p className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                {t("inv.newSupplier")}
              </p>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                <Input
                  value={supplierName}
                  onChange={(e) => setSupplierName(e.target.value)}
                  placeholder={t("inv.supplierName")}
                  className="h-10 min-w-[140px] flex-1"
                />
                <Input
                  value={supplierPhone}
                  onChange={(e) => setSupplierPhone(e.target.value)}
                  placeholder={t("inv.supplierPhone")}
                  inputMode="tel"
                  className="h-10 min-w-[130px] flex-1 tabular"
                />
                <Button
                  type="button"
                  size="sm"
                  onClick={() => void saveSupplier()}
                  disabled={supplierBusy || supplierName.trim().length < 2}
                  className="h-10 gap-1.5"
                >
                  <Plus className="size-3.5" />
                  {t("common.add")}
                </Button>
              </div>
            </div>
          )}

          {/* product picker -------------------------------------------- */}
          <div>
            <div className="flex items-stretch gap-1.5">
              <div className="relative min-w-0 flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={t("inv.searchProducts")}
                  className="pl-9"
                  inputMode="search"
                />
              </div>
              {/* Multi-scan: the lorry is a queue, so the camera stays open. */}
              <BarcodeScanButton
                variant="outline"
                className="h-11 shrink-0 px-2.5"
                label={t("inv.scanReceive")}
                title={t("scan.stockTitle")}
                hint={t("scan.stockHint")}
                continuous
                manualLabel={t("scan.manual")}
                manualAddLabel={t("scan.manualAdd")}
                manualPlaceholder={t("scan.manualPlaceholder")}
                torchLabel={t("scan.torch")}
                cameraDeniedLabel={t("scan.cameraDenied")}
                onScan={scanIntoDelivery}
              />
            </div>
            {/* A dish belongs to the other door — say so instead of "no results". */}
            {dishHit ? (
              <div className="mt-2 rounded-lg border border-warning/40 bg-warning/5 px-3 py-2">
                <p className="flex items-center gap-1.5 text-[11.5px] font-semibold">
                  <TriangleAlert className="size-3.5 shrink-0 text-warning" aria-hidden />
                  {t("inv.receiveDishTitle")} · {dishHit.product.name}
                </p>
                <p className="mt-0.5 text-[10.5px] leading-snug text-muted-foreground">
                  {t("inv.receiveDishNote")}
                </p>
              </div>
            ) : null}

            <div className="mt-2 max-h-[150px] overflow-y-auto rounded-lg border">
              {matches.length === 0 ? (
                <p className="px-3 py-4 text-center text-[12px] text-muted-foreground">
                  {t("common.noResults")}
                </p>
              ) : (
                <ul className="divide-y">
                  {matches.map((row) => (
                    <li key={row.product.id}>
                      <button
                        type="button"
                        onClick={() => addLine(row)}
                        className="flex min-h-[44px] w-full items-center gap-2.5 px-2.5 py-1.5 text-left hover:bg-muted"
                      >
                        <span className="text-base">{row.product.emoji ?? "📦"}</span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[12.5px] font-semibold">
                            {row.product.name}
                          </span>
                          <span className="block font-mono text-[9.5px] uppercase text-muted-foreground">
                            {row.product.sku} · {row.display_qty} {row.display_unit} {t("inv.onHand").toLowerCase()}
                          </span>
                        </span>
                        <Plus className="size-3.5 shrink-0 text-muted-foreground" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          {/* received lines -------------------------------------------- */}
          {lines.length > 0 && (
            <ul className="divide-y rounded-lg border">
              {lines.map((line) => {
                const math = maths.find((m) => m.line.key === line.key)?.math;
                const pieces = Math.max(1, packPieces(line.pack) || 1);
                const level = rowsByProduct.get(line.product.id);
                // A pantry kilo and a single bottle have one way to be counted, so
                // the package / pieces / pack label row would only ask a question
                // with one answer. It is drawn only where the ladder is real.
                const ladder = unitsFor(line.product.id).filter((u) => u.base_unit_multiplier > 1);
                const showPackLadder = receivesInPacks(line.product) && ladder.length > 0;
                return (
                  <li key={line.key} className="px-2.5 py-2">
                    <div className="flex items-start gap-2">
                      <span className="text-base">{line.product.emoji ?? "📦"}</span>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[12.5px] font-semibold">{line.product.name}</p>
                        <p className="text-[10px] text-muted-foreground">
                          {t("inv.onHand")}: {level?.stock_packs ?? 0} × {level?.display_unit ?? line.product.base_unit} ·{" "}
                          {t("inv.buying")} {ugxPlain(level?.avg_cost_pack ?? 0)}
                        </p>
                      </div>
                      <button
                        type="button"
                        aria-label={t("common.remove")}
                        onClick={() => setLines((prev) => prev.filter((l) => l.key !== line.key))}
                        className="flex size-9 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    </div>

                    <div className="mt-1.5 space-y-1.5">
                      {/* Preset dropdown, or the pack this delivery actually came
                          in. Raw stock skips it entirely: five kilos of beef and
                          a sack of posho are counted, never cartoned, and asking
                          for a pack label is what made kitchens give up. */}
                      {showPackLadder ? (
                        <PackEditor
                          id={`pack-${line.key}`}
                          value={line.pack}
                          onChange={(pack) => setPack(line.key, pack)}
                          packageCost={line.quantity > 0 ? line.lineCost / line.quantity : line.lineCost}
                          productPacks={productPacksOf(unitsFor(line.product.id))}
                        />
                      ) : (
                        <p className="rounded-md bg-muted/60 px-2 py-1 text-[10px] leading-snug text-muted-foreground">
                          {receivesInPacks(line.product)
                            ? t("inv.singleUnitNote", { unit: line.product.base_unit })
                            : t("inv.bulkNote", { unit: line.product.base_unit })}
                        </p>
                      )}

                      <div className="grid grid-cols-12 gap-1.5">
                      <label className="col-span-4">
                        <span className="mb-0.5 block text-[9px] font-bold uppercase tracking-wide text-muted-foreground">
                          {showPackLadder
                            ? t("inv.quantity")
                            : `${t("inv.quantity")} (${line.product.base_unit})`}
                        </span>
                        <NumericInput
                          value={line.quantity}
                          min={1}
                          emptyFallback={1}
                          onValueChange={(next) => patch(line.key, { quantity: next ?? 0 })}
                          className="h-10 tabular"
                        />
                      </label>
                      <label className="col-span-8">
                        <span className="mb-0.5 block text-[9px] font-bold uppercase tracking-wide text-muted-foreground">
                          {t("inv.lineCost")}
                        </span>
                        <NumericInput
                          value={line.lineCost || null}
                          min={0}
                          emptyFallback={0}
                          onValueChange={(next) => patch(line.key, { lineCost: next ?? 0 })}
                          placeholder="0"
                          className="h-10 tabular"
                        />
                      </label>
                      {expiryOn ? (
                      <>
                      <label className="col-span-6">
                        <span className="mb-0.5 flex items-center gap-1 text-[9px] font-bold uppercase tracking-wide text-muted-foreground">
                          {t("inv.expiry")}
                          {line.product.expiry_tracked && (
                            <span className="text-destructive">*</span>
                          )}
                        </span>
                        <Input
                          type="date"
                          value={line.expiryDate}
                          onChange={(e) => patch(line.key, { expiryDate: e.target.value })}
                          className={cn(
                            line.product.expiry_tracked && !line.expiryDate && "border-destructive/60",
                          )}
                        />
                      </label>
                      <label className="col-span-6">
                        <span className="mb-0.5 block text-[9px] font-bold uppercase tracking-wide text-muted-foreground">
                          {t("batch.batch")} <span className="normal-case">({t("common.optional")})</span>
                        </span>
                        <Input
                          value={line.batchNumber}
                          onChange={(e) => patch(line.key, { batchNumber: e.target.value })}
                          placeholder="B-2041"
                        />
                      </label>
                      </>
                      ) : null}
                    </div>
                    </div>

                    {math && math.baseQty > 0 && (
                      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md bg-muted/60 px-2 py-1.5 text-[10.5px]">
                        <span className="font-semibold">
                          +{math.baseQty.toLocaleString("en-UG")} {line.product.base_unit}
                        </span>
                        <span className="text-muted-foreground tabular">
                          {t("inv.unitCost")} {ugxPlain(math.costPerPackage)}
                        </span>
                        <span className="text-muted-foreground tabular">
                          {t("prod.costPerBase", { unit: line.product.base_unit })}:{" "}
                          {(math.costPerBaseUnitMicros / COST_SCALE).toFixed(4)}
                        </span>
                        <span className="font-semibold text-brand tabular">
                          {t("inv.costPerPcs")} {ugxExact(math.costPerPackage / pieces)}
                        </span>
                        {level && math.baseQty > 0 && (
                          <span className="text-muted-foreground tabular">
                            {t("inv.newAvg")}{" "}
                            {(
                              calculateWeightedCost({
                                onHandBase: level.quantity,
                                averageCostMicros: Math.round(level.avg_cost_per_base_unit * COST_SCALE),
                                receivedBase: math.baseQty,
                                receivedCostMicros: math.costPerBaseUnitMicros,
                              }).avgCostMicros / COST_SCALE
                            ).toFixed(2)}
                          </span>
                        )}
                        {math.profitPerPackage > 0 && (
                          <span className="ml-auto font-semibold text-success tabular">
                            {t("prod.profit")} {ugxPlain(math.profitPerPackage)}
                          </span>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}

          {/* invoice total --------------------------------------------- */}
          <div className="rounded-lg border p-2.5">
            <div className="flex items-end gap-2">
              <label className="min-w-0 flex-1">
                <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                  {t("inv.totalCost")}
                </span>
                <div className="flex items-center gap-1.5">
                  <span className="text-[11px] font-semibold text-muted-foreground">UGX</span>
                  <NumericInput
                    value={invoiceTotal === "" ? null : Number(invoiceTotal)}
                    min={0}
                    onValueChange={(next) => setInvoiceTotal(next == null ? "" : String(next))}
                    placeholder={String(lineSum)}
                    className="tabular"
                  />
                </div>
              </label>
              {difference !== 0 && (
                <Button type="button" variant="outline" size="sm" onClick={spread} className="h-11 gap-1.5">
                  <TriangleAlert className="size-3.5" />
                  {t("inv.spread")}
                </Button>
              )}
            </div>
            <p className="mt-1 text-[10px] leading-snug text-muted-foreground">
              {difference === 0 ? t("inv.totalCostHint") : t("inv.totalMismatch", { amount: ugxPlain(Math.abs(difference)) })}
            </p>
          </div>

          {/* transport ------------------------------------------------- */}
          <div className="rounded-lg border p-2.5">
            <Label htmlFor="intake-transport" className="text-[12.5px]">
              {t("inv.transport")}
            </Label>
            <p className="mt-0.5 text-[10.5px] leading-snug text-muted-foreground">
              {t("inv.transportHint")}
            </p>
            <div className="mt-1.5 flex items-center gap-1.5">
              <Input
                id="intake-transport"
                inputMode="numeric"
                value={transport}
                onChange={(e) => setTransport(e.target.value)}
                placeholder="0"
                className="tabular"
              />
              <div className="flex shrink-0 gap-1">
                {(["value", "quantity"] as const).map((basis) => (
                  <button
                    key={basis}
                    type="button"
                    onClick={() => setTransportBasis(basis)}
                    aria-pressed={transportBasis === basis}
                    className={cn(
                      "h-10 rounded-md border px-2 text-[10px] font-bold uppercase tracking-wide",
                      transportBasis === basis
                        ? "border-foreground bg-foreground text-background"
                        : "bg-card",
                    )}
                  >
                    {basis === "value" ? t("inv.transportByValue") : t("inv.transportByQty")}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* payment --------------------------------------------------- */}
          <div className="rounded-lg border p-2.5">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <Label htmlFor="intake-paid" className="text-[12.5px]">
                  {t("inv.paidNow")}
                </Label>
                <p className="mt-0.5 text-[10.5px] leading-snug text-muted-foreground">
                  {t("inv.paidHint")}
                </p>
              </div>
              <Switch id="intake-paid" checked={paid} onCheckedChange={setPaid} />
            </div>
            <div className="mt-2 flex items-center justify-between gap-3 border-t pt-2">
              <div className="min-w-0">
                <Label htmlFor="intake-vat" className="text-[12.5px]">
                  {t("inv.vatCharged")}
                </Label>
                <p className="mt-0.5 text-[10.5px] leading-snug text-muted-foreground">{t("inv.vatChargedHint")}</p>
              </div>
              <Switch id="intake-vat" checked={vatCharged} onCheckedChange={setVatCharged} />
            </div>
            <label className="mt-2 block">
              <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                {t("inv.note")}
              </span>
              <Input
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder={t("inv.notePlaceholder")}
              />
            </label>
            {!paid && (
              <label className="mt-2 block">
                <span className="mb-1 flex items-center justify-between gap-2">
                  <span className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                    {t("inv.terms")}
                  </span>
                  <Badge variant="warning">{t("inv.onAccount")}</Badge>
                </span>
                <Input
                  inputMode="numeric"
                  value={termsDays}
                  onChange={(e) => setTermsDays(e.target.value)}
                  placeholder="14"
                  className="tabular"
                />
                <span className="mt-0.5 block text-[10px] text-muted-foreground">{t("inv.termsHint")}</span>
              </label>
            )}
            {paid && (
              <div className="mt-2 flex gap-1.5">
                {METHOD_ORDER.map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setMethod(m)}
                    aria-pressed={method === m}
                    className={cn(
                      "h-10 flex-1 rounded-md border text-[10.5px] font-bold uppercase tracking-wide transition-colors",
                      method === m ? "border-foreground bg-foreground text-background" : "bg-card",
                    )}
                  >
                    {m === "cash" ? t("common.cash") : m === "mtn_momo" ? "MTN" : "Airtel"}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="sticky bottom-0 flex items-center gap-2 border-t bg-card px-4 py-3">
          <div className="min-w-0 flex-1">
            <p className="text-[9.5px] font-bold uppercase tracking-wide text-muted-foreground">
              {t("inv.deliveryCost")}
            </p>
            <p className="font-display text-[16px] font-bold tabular">
              {ugx(invoiceValue + Math.max(0, Math.round(Number(transport.replace(/[^\d]/g, "")) || 0)))}
            </p>
            <p className="truncate text-[10px] text-muted-foreground">
              {totalUnits.toLocaleString("en-UG")} {t("inv.baseUnits")}
              {supplier ? ` · ${supplier.name}` : ""}
            </p>
          </div>
          <Button variant="outline" onClick={() => onOpenChange(false)} className="hidden sm:inline-flex">
            {t("common.cancel")}
          </Button>
          <Button
            onClick={() => void submit()}
            disabled={busy || lines.length === 0 || !supplierId || missingExpiry}
            className="gap-1.5"
          >
            <PackagePlus className="size-4" />
            {t("inv.saveDelivery")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
