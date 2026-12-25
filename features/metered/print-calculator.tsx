"use client";

/**
 * POS → “Print / copy calculator”.
 *
 * The counter's real argument is not “what does the cart total”, it is “how much
 * is 24 colour pages, double-sided, on A3?” — asked before the machine starts.
 * So this dialog is a calculator first and a cart button second: it shows the
 * chosen tier, the per-page rate, the sheets the ream will lose, whether the
 * minimum charge or the rounding step lifted the number, and only then adds the
 * job to the cart as its own line.
 *
 * The arithmetic is `priceMetered` — the same function the receipt and the tests
 * use — so a figure read out loud here cannot disagree with the one charged.
 */
import * as React from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { Calculator, Loader2, Plus, Printer } from "lucide-react";
import { toast } from "sonner";
import { useSession } from "@/components/providers/session-provider";
import { useI18n } from "@/lib/i18n/provider";
import { ugx } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { EmptyState } from "@/components/shared/bits";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { activeMeteredServices } from "@/lib/db/metered";
import { METERED_LIMITS, jobSummary, priceMetered } from "@/lib/metered/pricing";
import type { MeteredPaperSize, MeteredService } from "@/types/domain";
import type { PosProduct } from "@/features/pos/use-pos-data";

/** One metered job, ready for the cart. */
export type MeteredCartJob = {
  /** The till product the service sells as — never a stock-tracked row. */
  product: PosProduct;
  unitPrice: number;
  note: string;
  consumables: { product: PosProduct; quantity: number }[];
};

const PAPER_SIZES: MeteredPaperSize[] = ["A4", "A3"];

export function PrintCalculatorDialog({
  open,
  onOpenChange,
  products,
  onAdd,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  products: PosProduct[];
  onAdd: (job: MeteredCartJob) => void;
}) {
  const { t } = useI18n();
  const { branch } = useSession();
  const services = useLiveQuery(
    async () => (branch?.id ? activeMeteredServices(branch.id) : []),
    [branch?.id],
  );
  const byId = React.useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);

  const pageServices = React.useMemo(
    () => (services ?? []).filter((s) => s.billing_mode === "PER_UNIT_TIERED"),
    [services],
  );

  const [serviceId, setServiceId] = React.useState<string | null>(null);
  const [pages, setPages] = React.useState(1);
  const [colour, setColour] = React.useState(false);
  const [duplex, setDuplex] = React.useState(false);
  const [paper, setPaper] = React.useState<MeteredPaperSize>("A4");

  // Open on the branch's first price list, and keep the choice valid if the
  // manager retires the one the dialog was showing.
  React.useEffect(() => {
    if (!open) return;
    if (pageServices.length === 0) {
      setServiceId(null);
      return;
    }
    if (!serviceId || !pageServices.some((s) => s.id === serviceId)) {
      setServiceId(pageServices[0].id);
    }
  }, [open, pageServices, serviceId]);

  const service: MeteredService | null =
    pageServices.find((s) => s.id === serviceId) ?? pageServices[0] ?? null;
  const product = service ? byId.get(service.product_id) ?? null : null;

  const price = service
    ? priceMetered(service, { pages, colour, duplex, paper })
    : null;

  const consumableLines = React.useMemo(() => {
    if (!price) return [];
    return price.consumables
      .map((row) => {
        const item = byId.get(row.product_id);
        return item ? { product: item, quantity: row.quantity } : null;
      })
      .filter((row): row is { product: PosProduct; quantity: number } => Boolean(row));
  }, [price, byId]);

  const missing = price
    ? price.consumables.filter((row) => !byId.has(row.product_id))
    : [];
  const canAdd = Boolean(service && product && price && missing.length === 0);

  const reset = () => {
    setPages(1);
    setColour(false);
    setDuplex(false);
    setPaper("A4");
  };

  const add = () => {
    if (!service || !product || !price) return;
    onAdd({
      product,
      unitPrice: price.totalUgx,
      note: jobSummary({ pages, colour, duplex, paper }, price),
      consumables: consumableLines,
    });
    toast.success(
      t("metered.added", {
        amount: ugx(price.totalUgx),
        station: service.name,
      }),
    );
    reset();
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Calculator className="size-4" aria-hidden />
            {t("metered.title")}
          </DialogTitle>
          <DialogDescription>{t("metered.hint")}</DialogDescription>
        </DialogHeader>

        {services === undefined ? (
          <div className="flex items-center justify-center py-10 text-muted-foreground">
            <Loader2 className="size-5 animate-spin" aria-hidden />
          </div>
        ) : pageServices.length === 0 ? (
          <EmptyState
            title={t("metered.noServices")}
            description={t("metered.noServicesHint")}
            icon={Printer}
          />
        ) : (
          <div className="space-y-4">
            {/* Price list ------------------------------------------------- */}
            <div className="space-y-1.5">
              <Label>{t("metered.service")}</Label>
              <div className="flex flex-wrap gap-1.5">
                {pageServices.map((row) => (
                  <button
                    key={row.id}
                    type="button"
                    onClick={() => setServiceId(row.id)}
                    className={cn(
                      "rounded-md border px-2.5 py-1.5 text-[11.5px] font-semibold",
                      row.id === service?.id
                        ? "border-brand bg-brand-soft text-brand-ink"
                        : "text-muted-foreground hover:border-foreground/40",
                    )}
                  >
                    {row.name}
                  </button>
                ))}
              </div>
            </div>

            {/* Pages ------------------------------------------------------ */}
            <div className="space-y-1.5">
              <Label htmlFor="metered-pages">{t("metered.pages")}</Label>
              <div className="flex items-center gap-2">
                <Input
                  id="metered-pages"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={METERED_LIMITS.maxPages}
                  value={pages}
                  onChange={(event) => {
                    const next = Math.round(Number(event.target.value) || 1);
                    setPages(Math.max(1, Math.min(METERED_LIMITS.maxPages, next)));
                  }}
                  className="w-24 text-center text-[15px] font-bold tabular"
                />
                <div className="flex flex-wrap gap-1">
                  {[1, 5, 10, 50, 100].map((quick) => (
                    <button
                      key={quick}
                      type="button"
                      onClick={() => setPages(quick)}
                      className="rounded border px-2 py-1 text-[11px] font-semibold tabular text-muted-foreground hover:border-foreground/40 hover:text-foreground"
                    >
                      {quick}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Modifiers -------------------------------------------------- */}
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setColour((v) => !v)}
                aria-pressed={colour}
                className={cn(
                  "rounded-md border px-2.5 py-2 text-left text-[11.5px] font-semibold",
                  colour ? "border-brand bg-brand-soft text-brand-ink" : "text-muted-foreground",
                )}
              >
                {t("metered.colour")}
                {service && service.colour_uplift_pct > 0 ? (
                  <span className="ml-1 tabular opacity-70">+{service.colour_uplift_pct}%</span>
                ) : null}
              </button>
              <button
                type="button"
                onClick={() => setDuplex((v) => !v)}
                aria-pressed={duplex}
                className={cn(
                  "rounded-md border px-2.5 py-2 text-left text-[11.5px] font-semibold",
                  duplex ? "border-brand bg-brand-soft text-brand-ink" : "text-muted-foreground",
                )}
              >
                {t("metered.duplex")}
              </button>
              <div className="col-span-2 flex items-center gap-1.5">
                <span className="text-[11px] font-medium text-muted-foreground">
                  {t("metered.paper")}
                </span>
                {PAPER_SIZES.map((size) => (
                  <button
                    key={size}
                    type="button"
                    onClick={() => setPaper(size)}
                    aria-pressed={paper === size}
                    className={cn(
                      "rounded-md border px-2 py-1 text-[11px] font-bold",
                      paper === size
                        ? "border-brand bg-brand-soft text-brand-ink"
                        : "text-muted-foreground",
                    )}
                  >
                    {size}
                    {size === "A3" && service && service.a3_uplift_pct > 0
                      ? ` +${service.a3_uplift_pct}%`
                      : ""}
                  </button>
                ))}
              </div>
            </div>

            {/* The number ------------------------------------------------- */}
            {price ? (
              <div className="rounded-lg border bg-muted/40 p-3">
                <div className="flex items-baseline justify-between">
                  <span className="text-[11px] font-medium text-muted-foreground">
                    {t("metered.total")}
                  </span>
                  <span className="font-display text-[24px] font-bold leading-none tabular">
                    {ugx(price.totalUgx)}
                  </span>
                </div>
                <dl className="mt-2 space-y-1 text-[11px] text-muted-foreground">
                  <div className="flex justify-between gap-2">
                    <dt>
                      {t("metered.unitRate")}{" "}
                      <Badge variant="muted">
                        {price.tierIndex === 0
                          ? t("metered.baseTier")
                          : t("metered.tier", { count: price.tierIndex })}
                      </Badge>
                    </dt>
                    <dd className="tabular">{ugx(price.unitRateUgx)}</dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt>
                      {t("metered.gross")} · {price.pages}
                    </dt>
                    <dd className="tabular">{ugx(price.grossUgx)}</dd>
                  </div>
                  {price.floorApplied ? (
                    <div className="flex justify-between gap-2">
                      <dt>{t("metered.floor")}</dt>
                      <dd className="tabular">{ugx(service?.min_charge_ugx ?? 0)}</dd>
                    </div>
                  ) : null}
                  {price.roundedUpUgx > 0 ? (
                    <div className="flex justify-between gap-2">
                      <dt>{t("metered.rounding")}</dt>
                      <dd className="tabular">+{ugx(price.roundedUpUgx)}</dd>
                    </div>
                  ) : null}
                  <div className="flex justify-between gap-2">
                    <dt>{t("metered.sheets")}</dt>
                    <dd className="tabular">{price.sheets}</dd>
                  </div>
                  {consumableLines.map((row) => (
                    <div key={row.product.id} className="flex justify-between gap-2">
                      <dt>
                        {t("metered.consumes", {
                          qty: row.quantity,
                          name: row.product.name,
                        })}
                      </dt>
                      <dd className="tabular">{t("metered.uses", { qty: row.quantity })}</dd>
                    </div>
                  ))}
                </dl>
                {missing.length > 0 ? (
                  <p className="mt-2 text-[11px] font-semibold text-destructive">
                    {t("metered.consumableMissing")}
                  </p>
                ) : null}
              </div>
            ) : null}
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t("common.close")}
          </Button>
          <Button onClick={add} disabled={!canAdd}>
            <Plus className="size-3.5" aria-hidden />
            {t("metered.add")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
