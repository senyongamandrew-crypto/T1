"use client";

/**
 * Scan-to-receive: the delivery arrives, the shop has a phone, no typing.
 *
 * One shared `<BarcodeScanner />` (the till uses the same one) feeds this flow,
 * and the flow has exactly two answers to a sticker:
 *
 *   · **It is on the shelf already** → `QuickRestockSheet`, opened on the pack
 *     that sticker belongs to, with "Save & scan next" so the queue of items on
 *     the lorry is a queue of beeps.
 *   · **It is new** → Add Product, barcode pre-filled and locked (typing it again
 *     is how a digit gets lost), cursor on the name, and the scanner waiting
 *     behind it to carry on receiving.
 *
 * The lookups go through `lib/inventory/barcode.ts` — the same normalisation the
 * till uses — so `0012345678905` on the carton and on the bottle both resolve,
 * and a leading zero is never eaten by a number conversion.
 */

import * as React from "react";
import { toast } from "sonner";
import { useI18n } from "@/lib/i18n/provider";
import { findSaleMatch, barcodeOwner, type SaleHit } from "@/lib/inventory/barcode";
import type { Product, ProductSellingUnit } from "@/types/domain";
import { BarcodeScanner } from "@/components/shared/barcode-scanner";
import { Button } from "@/components/ui/button";
import { QuickRestockSheet, type RestockSaveMode, type RestockTarget } from "./quick-restock-sheet";
import { ProductSheet } from "./product-sheet";
import type { InventoryData } from "./use-inventory-data";

type Scanned = Product & { units: ProductSellingUnit[]; sell_unit: ProductSellingUnit | null };

export function ScanReceiveFlow({
  open,
  onOpenChange,
  data,
  initialCode = null,
  onConsumeInitialCode,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  data: InventoryData;
  /** A barcode handed over from the till ("Add to stock"). */
  initialCode?: string | null;
  onConsumeInitialCode?: () => void;
}) {
  const { t } = useI18n();
  const [stage, setStage] = React.useState<"scan" | "restock" | "product">("scan");
  const [target, setTarget] = React.useState<RestockTarget | null>(null);
  const [newCode, setNewCode] = React.useState<string | null>(null);

  /** Every product with its packs attached, so one lookup serves both screens. */
  const scannable = React.useMemo<Scanned[]>(
    () =>
      data.rows.map((row) => {
        const units = (data.unitsByProduct.get(row.product.id) ?? []).filter((u) => u.is_active);
        return {
          ...row.product,
          units,
          sell_unit: units.find((u) => u.is_default_sale_unit) ?? units[0] ?? null,
        };
      }),
    [data.rows, data.unitsByProduct],
  );

  const lookup = React.useCallback(
    (code: string): SaleHit<Scanned, ProductSellingUnit> | null => findSaleMatch(scannable, code),
    [scannable],
  );

  /**
   * One code in, one sheet out. Returns `false` for a code the app cannot place,
   * so the scanner buzzes its error tone and keeps the camera running — an
   * unknown sticker must never look like a successful scan.
   */
  const handleCode = React.useCallback(
    (code: string) => {
      const hit = lookup(code);
      if (hit) {
        setTarget({ product: hit.product, unit: hit.unit, code });
        setStage("restock");
        return true;
      }
      setNewCode(code);
      setStage("product");
      toast.info(t("qr.newBarcode"), { description: t("scan.notFoundHint", { code }) });
      return true;
    },
    [lookup, t],
  );

  // Start clean every time the flow is opened.
  React.useEffect(() => {
    if (!open) return;
    setStage("scan");
    setTarget(null);
    setNewCode(null);
  }, [open]);

  // A code handed over from the till is opened as if it had just been scanned.
  React.useEffect(() => {
    if (!open || !initialCode) return;
    handleCode(initialCode);
    onConsumeInitialCode?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialCode]);

  const finish = (mode: RestockSaveMode) => {
    if (mode === "next") {
      setTarget(null);
      setStage("scan");
      return;
    }
    setTarget(null);
    onOpenChange(false);
  };

  /** The barcode typed into the product form belongs to a product already. */
  const openExisting = (barcode: string) => {
    const owner = barcodeOwner(
      [...data.unitsByProduct.values()].flat(),
      barcode,
    );
    if (!owner) return;
    const row = data.rows.find((r) => r.product.id === owner.product_id);
    if (!row) return;
    setStage("restock");
    setTarget({
      product: row.product,
      unit: (data.unitsByProduct.get(row.product.id) ?? []).find((u) => u.id === owner.unit_id) ?? null,
      code: barcode,
    });
  };

  return (
    <>
      <BarcodeScanner
        open={open && stage === "scan"}
        onOpenChange={(next) => {
          if (!next) onOpenChange(false);
        }}
        onScan={handleCode}
        title={t("scan.stockTitle")}
        hint={t("scan.stockHint")}
        continuous
        manualLabel={t("scan.manual")}
        manualAddLabel={t("scan.manualAdd")}
        manualPlaceholder={t("scan.manualPlaceholder")}
        torchLabel={t("scan.torch")}
        cameraDeniedLabel={t("scan.cameraDenied")}
        footer={
          <Button variant="outline" className="w-full" onClick={() => onOpenChange(false)}>
            {t("scan.done")}
          </Button>
        }
      />

      <QuickRestockSheet
        open={open && stage === "restock"}
        onOpenChange={(next) => {
          if (!next) {
            setStage("scan");
            setTarget(null);
          }
        }}
        data={data}
        target={target}
        onSaved={finish}
      />

      <ProductSheet
        open={open && stage === "product"}
        onOpenChange={(next) => {
          if (!next) {
            setNewCode(null);
            // Straight back to the camera: the lorry is not unloaded yet.
            setStage("scan");
          }
        }}
        data={data}
        productId={null}
        initialBarcode={newCode}
        lockBarcode
        onSaved={() => {
          setNewCode(null);
          setStage("scan");
        }}
        onExistingBarcode={openExisting}
      />
    </>
  );
}
