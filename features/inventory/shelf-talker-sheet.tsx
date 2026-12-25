"use client";

/**
 * Shelf talkers — the label that goes on the shelf edge.
 *
 * A talker says four things and no more: what it is, the barcode, the price for
 * one unit, and the bin it belongs to. It is generated from the same product row
 * the till sells, so the price on the shelf cannot drift from the price at the
 * counter — which is the entire point of printing it from the app instead of
 * writing it out by hand.
 *
 * Two papers, because Ugandan shops print both: an 80 mm thermal roll (the same
 * printer as the receipt) for a shelf strip, and an A4 sheet of labels for a bay
 * that was just reset. `@page` is switched at print time, because a page size is
 * the one thing CSS cannot vary per element.
 */
import * as React from "react";
import { Printer, Tag } from "lucide-react";
import { useI18n } from "@/lib/i18n/provider";
import { cn } from "@/lib/utils";
import { ugxPlain } from "@/lib/format";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { talkersForBin, type ShelfTalker } from "@/lib/inventory/shelf";
import type { ShelfLocation } from "@/types/domain";

type TalkerPaper = "thermal" | "a4";

/** The product fields a talker prints. */
export type TalkerProduct = {
  id: string;
  name: string;
  barcode: string | null;
  sell_price: number;
  unit: string;
};

export function ShelfTalkerSheet({
  open,
  onOpenChange,
  location,
  products,
  priceOf,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The bin the talkers belong to. Null while the sheet is closed. */
  location: ShelfLocation | null;
  /** The products to print — one, or every line in the bin. */
  products: TalkerProduct[];
  /** The default selling unit's price, when the till opens on one. */
  priceOf?: (productId: string) => number | null | undefined;
}) {
  const { t } = useI18n();
  const [paper, setPaper] = React.useState<TalkerPaper>("thermal");

  React.useEffect(() => {
    if (open) setPaper("thermal");
  }, [open]);

  const talkers = React.useMemo(
    () => (location ? talkersForBin(products, location, priceOf) : []),
    [location, products, priceOf],
  );

  /**
   * Print one paper at a time. The `@page` rule is injected per print run and
   * removed on `afterprint`, so a shelf strip and an A4 sheet never fight over
   * the roll size — and the receipt printer keeps its own 80 mm rule afterwards.
   */
  const print = () => {
    const style = document.createElement("style");
    style.id = "shelf-talker-page";
    style.textContent =
      paper === "a4"
        ? "@page { size: A4 portrait; margin: 8mm; }"
        : "@page { size: 80mm auto; margin: 0; }";
    document.head.appendChild(style);
    const cleanup = () => {
      style.remove();
      window.removeEventListener("afterprint", cleanup);
    };
    window.addEventListener("afterprint", cleanup);
    window.print();
  };

  if (!location) return null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Tag className="size-4" />
            {t("shelf.talker")}
          </DialogTitle>
          <DialogDescription>{t("shelf.talkerHint")}</DialogDescription>
        </DialogHeader>

        <div className="flex items-center gap-1.5">
          {(
            [
              ["thermal", "shelf.thermal"],
              ["a4", "shelf.a4"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setPaper(key)}
              aria-pressed={paper === key}
              className={cn(
                "h-8 rounded-md border px-2.5 text-[11px] font-bold",
                paper === key
                  ? "border-foreground bg-foreground text-background"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {t(label)}
            </button>
          ))}
          <span className="ml-auto text-[10.5px] font-semibold text-muted-foreground tabular">
            {talkers.length} {t("common.items")}
          </span>
        </div>

        <div className="max-h-[52vh] overflow-auto rounded-lg border bg-muted/30 p-2">
          <div
            className={cn(
              "talker-print mx-auto bg-white text-black",
              paper === "thermal" ? "thermal w-[76mm] p-1.5" : "a4 w-full p-1",
            )}
          >
            {paper === "thermal" ? (
              <div className="space-y-1.5">
                {talkers.map((talker) => (
                  <ThermalSlip key={talker.product_id} talker={talker} />
                ))}
              </div>
            ) : (
              <div className="talker-grid grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                {talkers.map((talker) => (
                  <A4Label key={talker.product_id} talker={talker} />
                ))}
              </div>
            )}
          </div>
        </div>

        <Button onClick={print} disabled={talkers.length === 0} className="w-full gap-1.5">
          <Printer className="size-4" />
          {t("shelf.print")}
        </Button>
      </DialogContent>
    </Dialog>
  );
}

/** A 40-column strip, exactly as the thermal printer will set it. */
function ThermalSlip({ talker }: { talker: ShelfTalker }) {
  return (
    <div className="border-b border-dashed border-black/30 pb-1.5 font-mono text-[9px] leading-[1.35] last:border-0 last:pb-0">
      {talker.thermal.map((line, index) => (
        <div
          key={index}
          className={cn(
            "whitespace-pre",
            index === 1 || line.startsWith("BIN ") ? "font-bold" : undefined,
            line.startsWith("UGX ") ? "text-[11px] font-bold" : undefined,
          )}
        >
          {line}
        </div>
      ))}
    </div>
  );
}

/** One label on an A4 sheet: the same four facts, read from a metre away. */
function A4Label({ talker }: { talker: ShelfTalker }) {
  return (
    <div className="flex min-h-[26mm] flex-col justify-between rounded border border-black/40 p-1.5">
      <div>
        <div className="text-[10px] font-bold leading-tight">{talker.product_name}</div>
        <div className="mt-0.5 font-mono text-[8px] text-black/70">
          {talker.barcode ?? "—"}
        </div>
      </div>
      <div className="mt-1 flex items-end justify-between gap-1">
        <div className="font-mono text-[11px] font-bold">{ugxPlain(talker.price_ugx)}</div>
        <div className="rounded bg-black px-1 py-0.5 font-mono text-[9px] font-bold text-white">
          {talker.bin_code}
        </div>
      </div>
    </div>
  );
}
