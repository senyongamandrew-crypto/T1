"use client";

/**
 * Quick Restock — the sheet that opens the instant a delivery barcode is read.
 *
 * The scanner's job is to save the owner time, so this sheet asks only what the
 * delivery note cannot tell the app: how many packs arrived, what the supplier
 * charged for one, and what the shop sells it for. Everything else is already
 * known — the product, the pack it was last bought in, the shelf count, the
 * buying price it came in at.
 *
 * Two exits, both one tap:
 *
 *   · **Save & scan next** — writes the stock, keeps the receiving session open
 *     and re-opens the camera, because a delivery is a queue of items, not one.
 *   · **Save & done** — writes the stock and closes the session.
 *
 * The write itself is `receiveStock`, the same primitive the intake drawer uses:
 * it logs the movement (previous quantity, added quantity, new quantity, who and
 * when), re-blends the weighted average cost, and — since this sheet can change
 * the shelf price — writes the new price in the *same* transaction.
 */

import * as React from "react";
import { Loader2, PackagePlus, ScanLine } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/lib/i18n/provider";
import { platformErrorText } from "@/lib/platform/messages";
import { useSession } from "@/components/providers/session-provider";
import { ugx, ugxPlain } from "@/lib/format";
import { cn } from "@/lib/utils";
import { InventoryError, receiveStock } from "@/lib/db/inventory";
import { CatalogError, saveProductPack } from "@/lib/db/catalog";
import { quickRestockMath, restockBanner } from "@/lib/inventory/quick-restock";
import type { Product, ProductSellingUnit } from "@/types/domain";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { NumericInput } from "@/components/ui/numeric-input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { PackEditor, packError, packFromUnit, packPieces, productPacksOf, type PackValue } from "./pack-editor";
import type { InventoryData } from "./use-inventory-data";

export type RestockTarget = {
  product: Product;
  /** The pack whose sticker was scanned, when the label belonged to a pack. */
  unit: ProductSellingUnit | null;
  /** The code that opened the sheet, printed on it so the shop can check it. */
  code: string | null;
};

export type RestockSaveMode = "next" | "done";

export function QuickRestockSheet({
  open,
  onOpenChange,
  data,
  target,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  data: InventoryData;
  target: RestockTarget | null;
  onSaved: (mode: RestockSaveMode, summary: { packs: number; unitName: string; productName: string }) => void;
}) {
  const { t } = useI18n();
  const { staff, role, business, branch, requirePermission } = useSession();

  const row = target ? data.rows.find((r) => r.product.id === target.product.id) ?? null : null;
  const units = target ? (data.unitsByProduct.get(target.product.id) ?? []).filter((u) => u.is_active) : [];
  const packs = React.useMemo(() => productPacksOf(units), [units]);

  const [pack, setPack] = React.useState<PackValue>(() => packFromUnit({ unit_name: "Single Piece", base_unit_multiplier: 1 }));
  const [quantity, setQuantity] = React.useState<number | null>(1);
  const [cost, setCost] = React.useState<number | null>(0);
  const [sell, setSell] = React.useState<number | null>(0);
  const [expiry, setExpiry] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  /** Cost and price follow the pack until the owner types over them. */
  const [costTouched, setCostTouched] = React.useState(false);
  const [sellTouched, setSellTouched] = React.useState(false);

  const perBase = row?.avg_cost_per_base_unit ?? 0;
  const pieces = packPieces(pack);

  const unitForPieces = React.useCallback(
    (want: number) =>
      units.find((u) => u.base_unit_multiplier === want) ??
      units.find((u) => u.is_default_sale_unit) ??
      units[0] ??
      null,
    [units],
  );

  // Open on the scanned pack, priced at what that pack cost last time.
  React.useEffect(() => {
    if (!open || !target) return;
    const unit = target.unit ?? unitForPieces(1);
    const value = unit
      ? packFromUnit(unit)
      : { code: "single" as const, label: "Single Piece", pieces: "1" };
    const count = Math.max(1, unit?.base_unit_multiplier ?? 1);
    setPack(value);
    setQuantity(1);
    setCost(Math.max(0, Math.round(perBase * count)));
    setSell(Math.max(0, Math.round(unit?.retail_price ?? target.product.sell_price)));
    setExpiry("");
    setBusy(false);
    setCostTouched(false);
    setSellTouched(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, target?.product.id, target?.unit?.id]);

  // A different pack is a different price: follow it unless the owner has typed.
  const changePack = (next: PackValue) => {
    setPack(next);
    const count = packPieces(next);
    if (count < 1) return;
    const unit = units.find((u) => u.base_unit_multiplier === count) ?? null;
    if (!costTouched) setCost(Math.max(0, Math.round(perBase * count)));
    if (!sellTouched) setSell(Math.max(0, Math.round(unit?.retail_price ?? target?.product.sell_price ?? 0)));
  };

  const math = quickRestockMath({
    pieces: pieces || 1,
    quantity: quantity ?? 0,
    costPerPack: cost ?? 0,
    sellPrice: sell ?? 0,
    stockBefore: row?.quantity ?? 0,
    avgCostPerBaseBefore: perBase,
  });

  const problem = packError(pack);

  const save = async (mode: RestockSaveMode) => {
    if (!staff || !business || !branch || !target) return;
    if (!requirePermission("stock.adjust")) return;
    if (problem) {
      toast.error(t("pack.bad"), { description: target.product.name });
      return;
    }
    if (!quantity || quantity < 1) {
      toast.error(t("qr.qtyNeeded"));
      return;
    }
    if (target.product.expiry_tracked && !expiry) {
      toast.error(t("qr.expiryRequired"));
      return;
    }
    setBusy(true);
    try {
      const ctx = { business_id: business.id, branch_id: branch.id, staff, role };
      // A carton the till does not sell yet goes on this product's own ladder
      // first, so the next delivery of the same size needs no typing at all.
      let unit = target.unit && target.unit.base_unit_multiplier === pieces ? target.unit : null;
      if (!unit) {
        const same = units.find((u) => u.base_unit_multiplier === pieces) ?? null;
        unit =
          same ??
          (await saveProductPack({
            ctx,
            productId: target.product.id,
            label: pack.label,
            pieces,
          }));
      }

      const result = await receiveStock({
        ctx,
        supplierId: target.product.supplier_id ?? null,
        note: t("qr.note", { code: target.code ?? target.product.sku }),
        lines: [
          {
            product: target.product,
            quantity: math.packs,
            unit,
            unitCost: Math.max(0, Math.round(cost ?? 0)),
            lineTotal: math.lineTotal,
            retailPrice: Math.max(0, Math.round(sell ?? 0)),
            expiryDate: expiry || null,
          },
        ],
      });

      onSaved(mode, {
        packs: math.packs,
        unitName: unit?.unit_name ?? pack.label,
        productName: target.product.name,
      });
      toast.success(restockBanner(math.packs, unit?.unit_name ?? pack.label, target.product.name), {
        description: `${result.receiptNo} · ${ugx(result.totalCost)} · ${t("qr.shelfNow", {
          qty: math.stockAfter,
          unit: target.product.base_unit,
        })}`,
      });
      if (mode === "done") onOpenChange(false);
    } catch (err) {
      toast.error(
        platformErrorText(err, t) ??
          (err instanceof InventoryError || err instanceof CatalogError ? err.message : t("err.generic")),
      );
    } finally {
      setBusy(false);
    }
  };

  const code = target?.code ?? target?.product.barcode ?? null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md p-0">
        <div className="border-b px-4 pb-3 pt-4">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-[15px]">
              <PackagePlus className="size-4 text-brand" />
              {t("qr.title")}
            </DialogTitle>
            <DialogDescription className="text-[11.5px]">
              {t("qr.desc")}
            </DialogDescription>
          </DialogHeader>
        </div>

        <div className="space-y-3 px-4 py-3">
          {/* the product the sticker belongs to ---------------------------- */}
          <div className="rounded-lg border bg-muted/40 p-2.5">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="truncate text-[13.5px] font-bold leading-tight">{target?.product.name}</p>
                <p className="mt-0.5 text-[10.5px] text-muted-foreground">
                  {t("qr.onHand")}:{" "}
                  <span className="font-semibold tabular text-foreground">
                    {row ? row.display_qty : `0 ${target?.product.base_unit ?? ""}`}
                  </span>
                  {row ? ` · ${row.stock_packs} ${row.display_unit}` : ""}
                </p>
              </div>
              {code ? (
                <Badge variant="muted" className="shrink-0 font-mono text-[10px] tabular">
                  {code}
                </Badge>
              ) : null}
            </div>
          </div>

          {/* the pack, the count, the money -------------------------------- */}
          <div>
            <Label className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
              {t("qr.pack")}
            </Label>
            <PackEditor
              id="qr-pack"
              value={pack}
              onChange={changePack}
              productPacks={packs}
              packageCost={cost ?? 0}
              showError={false}
            />
          </div>

          <div className="grid grid-cols-2 gap-2">
            <label className="block">
              <Label htmlFor="qr-qty" className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                {t("qr.qty")}
              </Label>
              <NumericInput
                id="qr-qty"
                value={quantity}
                min={1}
                max={9_999}
                emptyFallback={1}
                autoFocus
                onValueChange={setQuantity}
                align="center"
                className="h-11 text-[15px] font-bold"
              />
            </label>
            <label className="block">
              <Label htmlFor="qr-cost" className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                {t("qr.cost")}
              </Label>
              <NumericInput
                id="qr-cost"
                value={cost}
                min={0}
                emptyFallback={0}
                onValueChange={(next) => {
                  setCost(next);
                  setCostTouched(true);
                }}
                align="right"
                className="h-11"
              />
            </label>
            <label className="block">
              <Label htmlFor="qr-sell" className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                {t("qr.sell")}
              </Label>
              <NumericInput
                id="qr-sell"
                value={sell}
                min={0}
                emptyFallback={0}
                onValueChange={(next) => {
                  setSell(next);
                  setSellTouched(true);
                }}
                align="right"
                className="h-11"
              />
            </label>
            <div className="flex flex-col justify-end">
              <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                {t("qr.margin")}
              </span>
              <div
                className={cn(
                  "flex h-11 items-center justify-center rounded-md border bg-field text-[17px] font-bold tabular",
                  math.marginPct < 0 ? "text-destructive" : "text-success",
                )}
              >
                {math.marginPct.toFixed(1)}%
              </div>
            </div>
          </div>

          {target?.product.expiry_tracked ? (
            <label className="block">
              <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                {t("qr.expiry")}
              </span>
              <Input
                type="date"
                value={expiry}
                onChange={(event) => setExpiry(event.target.value)}
                className="h-11"
              />
            </label>
          ) : null}

          {/* what the shelf will say --------------------------------------- */}
          <dl className="grid grid-cols-3 gap-2 rounded-lg border bg-card p-2 text-center">
            <div>
              <dt className="text-[9.5px] font-bold uppercase tracking-wide text-muted-foreground">
                {t("qr.added")}
              </dt>
              <dd className="text-[12.5px] font-bold tabular">{math.baseQty}</dd>
            </div>
            <div>
              <dt className="text-[9.5px] font-bold uppercase tracking-wide text-muted-foreground">
                {t("qr.lineCost")}
              </dt>
              <dd className="text-[12.5px] font-bold tabular">{ugxPlain(math.lineTotal)}</dd>
            </div>
            <div>
              <dt className="text-[9.5px] font-bold uppercase tracking-wide text-muted-foreground">
                {t("qr.shelfAfter")}
              </dt>
              <dd className="text-[12.5px] font-bold tabular">{math.stockAfter}</dd>
            </div>
          </dl>
          <p className="text-[10px] text-muted-foreground">
            {t("qr.perPiece", { cost: ugx(math.costPerPack), pieces: pieces || 0 })}
          </p>
        </div>

        <DialogFooter className="gap-1.5 border-t px-4 py-3">
          <Button variant="outline" onClick={() => void save("done")} disabled={busy} className="flex-1 gap-1.5">
            {busy ? <Loader2 className="size-3.5 animate-spin" /> : null}
            {t("qr.saveDone")}
          </Button>
          <Button onClick={() => void save("next")} disabled={busy} className="flex-1 gap-1.5">
            {busy ? <Loader2 className="size-3.5 animate-spin" /> : <ScanLine className="size-3.5" />}
            {t("qr.saveNext")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
