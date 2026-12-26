"use client";

/**
 * Write-off sheet — damaged, expired or missing stock.
 *
 * Receiving goods moved to its own screen (`intake-sheet.tsx`) once a delivery
 * started arriving in cartons and sacks. Writing off is still the same moment
 * the owner is standing at the counter with a crate of broken bottles, and it
 * still carries the one rule that makes the audit trail worth anything: a reason
 * of at least a few words, written down at the time, not after the fact.
 */

import * as React from "react";
import { Search, Skull, Trash2, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { platformErrorText } from "@/lib/platform/messages";
import { useI18n } from "@/lib/i18n/provider";
import { useSession } from "@/components/providers/session-provider";
import { ugx, ugxPlain } from "@/lib/format";
import { cn } from "@/lib/utils";
import { InventoryError, recordWastage, type WastageKind } from "@/lib/db/inventory";
import type { Product, ProductSellingUnit } from "@/types/domain";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NumericInput } from "@/components/ui/numeric-input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { InventoryData, InventoryRow } from "./use-inventory-data";

/**
 * One product being written off, counted the way it sits on this shelf: a crate
 * of milk, a sack of posho, not 12 000 grams. The base quantity is derived from
 * the rung the owner picks, so the arithmetic is never theirs to do.
 */
type WasteLine = { product: Product; quantity: number; unit: ProductSellingUnit | null };

export function WastageSheet({
  open,
  onOpenChange,
  data,
  initialProduct = null,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  data: InventoryData;
  initialProduct?: InventoryRow | null;
}) {
  const { t } = useI18n();
  const { staff, role, branch, business, requirePermission } = useSession();
  const [query, setQuery] = React.useState("");
  const [waste, setWaste] = React.useState<WasteLine[]>([]);
  const [kind, setKind] = React.useState<WastageKind>("damaged");
  const [reason, setReason] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [reasonError, setReasonError] = React.useState(false);

  React.useEffect(() => {
    if (!open) return;
    setQuery("");
    setBusy(false);
    setReason("");
    setReasonError(false);
    setKind("damaged");
    setWaste(initialProduct && initialProduct.quantity > 0 ? [openLine(initialProduct)] : []);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialProduct]);

  const rowsByProduct = React.useMemo(
    () => new Map(data.rows.map((r) => [r.product.id, r])),
    [data.rows],
  );

  /** The packages this product sits on the shelf in, smallest rung first. */
  const rungsFor = React.useCallback(
    (row: InventoryRow): ProductSellingUnit[] =>
      [...(data.unitsByProduct.get(row.product.id) ?? [])]
        .filter((u) => u.is_active && u.base_unit_multiplier <= Math.max(1, row.quantity))
        .sort((a, b) => a.base_unit_multiplier - b.base_unit_multiplier),
    [data.unitsByProduct],
  );

  const openLine = React.useCallback(
    (row: InventoryRow): WasteLine => {
      const rungs = rungsFor(row);
      const unit = rungs.find((u) => u.is_default_sale_unit) ?? rungs[rungs.length - 1] ?? null;
      return { product: row.product, quantity: 1, unit };
    },
    [rungsFor],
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
    return list.filter((r) => r.quantity > 0).slice(0, 40);
  }, [data.rows, query]);

  const add = (row: InventoryRow) => {
    if (waste.some((l) => l.product.id === row.product.id)) return;
    setWaste((prev) => [...prev, openLine(row)]);
    setQuery("");
  };

  /** Base units a line takes off the shelf — what the ledger and batches see. */
  const baseQtyOf = (line: WasteLine) =>
    Math.round(line.quantity) * Math.max(1, line.unit?.base_unit_multiplier ?? 1);

  const wasteValue = waste.reduce((sum, line) => {
    const row = rowsByProduct.get(line.product.id);
    const perBase = row?.avg_cost_per_base_unit ?? 0;
    return sum + Math.round(baseQtyOf(line) * perBase);
  }, 0);
  const wasteBase = waste.reduce((sum, line) => sum + baseQtyOf(line), 0);

  const submit = async () => {
    if (!staff || !branch || !business) return;
    if (!requirePermission("stock.adjust")) return;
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
        lines: waste.map((line) => ({
          product: line.product,
          quantity: Math.max(1, Math.round(line.quantity)),
          unit: line.unit,
        })),
        reason,
        kind,
      });
      toast.success(t("inv.writtenOffToast", { units: result.units, value: ugxPlain(result.writtenOffValue) }), {
        description: t("inv.wastageDesc"),
      });
      onOpenChange(false);
    } catch (err) {
      toast.error(platformErrorText(err, t) ?? (err instanceof InventoryError ? err.message : t("err.writeoff")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg p-0">
        <div className="border-b px-4 pb-3 pt-4">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <TriangleAlert className="size-4" />
              {t("inv.wastageTitle")}
            </DialogTitle>
            <DialogDescription>{t("inv.wastageDesc")}</DialogDescription>
          </DialogHeader>
        </div>

        <div className="space-y-3 px-4 py-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("inv.searchProducts")}
              className="pl-9"
              inputMode="search"
            />
          </div>

          <div className="max-h-[150px] overflow-y-auto rounded-lg border">
            {matches.length === 0 ? (
              <p className="px-3 py-4 text-center text-[12px] text-muted-foreground">{t("inv.none")}</p>
            ) : (
              <ul className="divide-y">
                {matches.map((row) => {
                  const already = waste.some((l) => l.product.id === row.product.id);
                  return (
                    <li key={row.product.id}>
                      <button
                        type="button"
                        disabled={already}
                        onClick={() => add(row)}
                        className={cn(
                          "flex min-h-[44px] w-full items-center gap-2.5 px-2.5 py-1.5 text-left transition-colors",
                          already ? "opacity-40" : "hover:bg-muted",
                        )}
                      >
                        <span className="text-base">{row.product.emoji ?? "📦"}</span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[12.5px] font-semibold">{row.product.name}</span>
                          <span className="block font-mono text-[9.5px] uppercase text-muted-foreground">
                            {row.product.sku} · {row.stock_packs} × {row.display_unit}
                          </span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {waste.length > 0 && (
            <ul className="divide-y rounded-lg border">
              {waste.map((line) => {
                const row = rowsByProduct.get(line.product.id);
                const rungs = row ? rungsFor(row) : [];
                const base = baseQtyOf(line);
                const maxPacks = row
                  ? Math.max(1, Math.floor(row.quantity / Math.max(1, line.unit?.base_unit_multiplier ?? 1)))
                  : 1;
                return (
                  <li key={line.product.id} className="px-2 py-2">
                    <div className="flex items-center gap-2">
                      <span className="text-base">{line.product.emoji ?? "📦"}</span>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[12.5px] font-semibold">{line.product.name}</p>
                        <p className="text-[10px] text-muted-foreground">
                          {row?.stock_packs ?? 0} × {row?.display_unit ?? line.product.base_unit} ·{" "}
                          {ugxPlain(row?.avg_cost_pack ?? 0)} {t("inv.buying").toLowerCase()}
                        </p>
                      </div>
                      {/* Type it, or tap − / +. Emptying the box is allowed: the
                          count is only settled to 1–{maxPacks} on blur, so "4"
                          can be typed over "1" without becoming "14". */}
                      <NumericInput
                        value={line.quantity}
                        min={1}
                        max={maxPacks}
                        emptyFallback={1}
                        stepper
                        aria-label={`${t("inv.quantity")} — ${line.product.name}`}
                        onValueChange={(next) =>
                          setWaste((prev) =>
                            prev.map((l) =>
                              l.product.id === line.product.id ? { ...l, quantity: next ?? 1 } : l,
                            ),
                          )
                        }
                        className="h-9 w-12 shrink-0 px-1 text-center text-[13px] font-bold"
                      />
                      {rungs.length > 1 ? (
                        <select
                          value={line.unit?.id ?? ""}
                          aria-label={t("inv.unit")}
                          onChange={(e) => {
                            const unit = rungs.find((u) => u.id === e.target.value) ?? null;
                            setWaste((prev) =>
                              prev.map((l) => (l.product.id === line.product.id ? { ...l, unit } : l)),
                            );
                          }}
                          className="h-10 min-w-0 flex-1 rounded-lg border border-input bg-card px-2 text-[11.5px] font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                        >
                          {rungs.map((u) => (
                            <option key={u.id} value={u.id}>
                              {u.unit_name}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <span className="shrink-0 text-[11px] font-semibold text-muted-foreground">
                          × {line.unit?.unit_name ?? line.product.base_unit}
                        </span>
                      )}
                      <button
                        type="button"
                        aria-label={t("common.remove")}
                        onClick={() => setWaste((prev) => prev.filter((l) => l.product.id !== line.product.id))}
                        className="flex size-10 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    </div>
                    <p className="mt-1 pl-7 text-[10px] tabular text-muted-foreground">
                      = {base.toLocaleString("en-UG")} {line.product.base_unit} ·{" "}
                      {ugxPlain(Math.round(base * (row?.avg_cost_per_base_unit ?? 0)))}
                    </p>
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
                "w-full rounded-lg border bg-card px-3 py-2 text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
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
        </div>

        <div className="sticky bottom-0 flex items-center gap-2 border-t bg-card px-4 py-3">
          <div className="min-w-0 flex-1">
            <p className="text-[9.5px] font-bold uppercase tracking-wide text-muted-foreground">
              {t("inv.writtenOff")}
            </p>
            <p className="font-display text-[16px] font-bold tabular">{ugx(wasteValue)}</p>
            {wasteBase > 0 && (
              <p className="text-[10px] text-muted-foreground tabular">
                {wasteBase.toLocaleString("en-UG")} {t("inv.baseUnits")}
              </p>
            )}
          </div>
          <Button variant="outline" onClick={() => onOpenChange(false)} className="hidden sm:inline-flex">
            {t("common.cancel")}
          </Button>
          <Button onClick={() => void submit()} disabled={busy || waste.length === 0} className="gap-1.5">
            <Skull className="size-4" />
            {t("inv.recordWastage")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
