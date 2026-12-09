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
import { useI18n } from "@/lib/i18n/provider";
import { useSession } from "@/components/providers/session-provider";
import { ugx, ugxPlain } from "@/lib/format";
import { cn } from "@/lib/utils";
import { InventoryError, recordWastage, type WastageKind } from "@/lib/db/inventory";
import type { Product } from "@/types/domain";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { InventoryData, InventoryRow } from "./use-inventory-data";

type WasteLine = { product: Product; quantity: number };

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
    setWaste(
      initialProduct && initialProduct.quantity > 0
        ? [{ product: initialProduct.product, quantity: 1 }]
        : [],
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialProduct]);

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
    return list.filter((r) => r.quantity > 0).slice(0, 40);
  }, [data.rows, query]);

  const add = (row: InventoryRow) => {
    if (waste.some((l) => l.product.id === row.product.id)) return;
    setWaste((prev) => [...prev, { product: row.product, quantity: 1 }]);
    setQuery("");
  };

  const wasteValue = waste.reduce(
    (sum, line) =>
      sum + Math.round(line.quantity) * (rowsByProduct.get(line.product.id)?.avg_cost ?? line.product.cost_price),
    0,
  );
  const wasteUnits = waste.reduce((sum, line) => sum + Math.round(line.quantity), 0);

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
        lines: waste,
        reason,
        kind,
      });
      toast.success(t("inv.writtenOffToast", { units: result.units, value: ugxPlain(result.writtenOffValue) }), {
        description: t("inv.wastageDesc"),
      });
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof InventoryError ? err.message : t("err.writeoff"));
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
                            {row.product.sku} · {row.quantity} {t("inv.onHand").toLowerCase()}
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
                const level = rowsByProduct.get(line.product.id);
                return (
                  <li key={line.product.id} className="flex items-center gap-2 px-2 py-2">
                    <span className="text-base">{line.product.emoji ?? "📦"}</span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[12.5px] font-semibold">{line.product.name}</p>
                      <p className="text-[10px] text-muted-foreground">
                        {level?.quantity ?? 0} {line.product.base_unit} ·{" "}
                        {ugxPlain(level?.avg_cost ?? 0)} {t("inv.buying").toLowerCase()}
                      </p>
                    </div>
                    <Input
                      type="number"
                      inputMode="numeric"
                      min={1}
                      max={level?.quantity ?? 1}
                      value={line.quantity}
                      aria-label={t("inv.quantity")}
                      onChange={(e) =>
                        setWaste((prev) =>
                          prev.map((l) =>
                            l.product.id === line.product.id
                              ? { ...l, quantity: Math.max(1, Math.round(Number(e.target.value) || 1)) }
                              : l,
                          ),
                        )
                      }
                      className="h-10 w-20 shrink-0 text-center tabular"
                    />
                    <button
                      type="button"
                      aria-label={t("common.remove")}
                      onClick={() =>
                        setWaste((prev) => prev.filter((l) => l.product.id !== line.product.id))
                      }
                      className="flex size-9 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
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
            {wasteUnits > 0 && (
              <p className="text-[10px] text-muted-foreground">
                {wasteUnits} {t("inv.baseUnits")}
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
