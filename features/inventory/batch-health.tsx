"use client";

/**
 * Expiry & batch health.
 *
 * The question this answers is not "what is expiring?" but "how much money is
 * about to die?". Every batch still on the shelf is valued at what the shop paid
 * for it — never at the price it hopes to get — and the three windows are
 * nested, so 30 days is inside 60, and 60 inside 90. A shop owner can see that
 * discounting a crate today saves more than writing it off on Friday.
 *
 * Batches are listed FEFO: the one that dies first is the one to price down
 * first. The action is deliberately the same screen as the price ladder, so
 * "reduce the price" is an edit, not a new concept to learn.
 */

import * as React from "react";
import { CalendarClock, PencilLine, Skull } from "lucide-react";
import { useI18n } from "@/lib/i18n/provider";
import { useFormat } from "@/lib/i18n/format";
import { ugx, ugxPlain } from "@/lib/format";
import { cn } from "@/lib/utils";
import { capitalAtRisk, daysUntil, expiryWindowOf, type ExpiryWindow } from "@/lib/inventory/intake";
import { splitBaseUnits } from "@/lib/inventory/units";
import { Badge } from "@/components/ui/badge";
import { Section } from "@/components/shared/section";
import type { InventoryData } from "./use-inventory-data";

type WindowKey = ExpiryWindow | "expired";

const WINDOWS: { key: WindowKey; label: string }[] = [
  { key: 30, label: "batch.d30" },
  { key: 60, label: "batch.d60" },
  { key: 90, label: "batch.d90" },
  { key: "expired", label: "inv.expired" },
];

export function BatchHealth({
  data,
  costVisible,
  onEditProduct,
}: {
  data: InventoryData;
  costVisible: boolean;
  onEditProduct: (productId: string) => void;
}) {
  const { t } = useI18n();
  const fmt = useFormat();
  const [window, setWindow] = React.useState<WindowKey>(60);

  const now = React.useMemo(() => new Date(), []);

  /** Every batch with stock left, soonest expiry first. */
  const live = React.useMemo(
    () =>
      data.batches
        .filter((b) => b.remaining_base_qty > 0)
        .sort((a, b) => (a.expiry_date ?? "9999").localeCompare(b.expiry_date ?? "9999")),
    [data.batches],
  );

  const counts = React.useMemo(() => {
    const out: Record<WindowKey, number> = { 30: 0, 60: 0, 90: 0, expired: 0 };
    for (const batch of live) {
      const bucket = expiryWindowOf(batch.expiry_date, now);
      if (bucket === null) continue;
      if (bucket === "expired") {
        out.expired += 1;
        continue;
      }
      if (bucket <= 30) out[30] += 1;
      if (bucket <= 60) out[60] += 1;
      if (bucket <= 90) out[90] += 1;
    }
    return out;
  }, [live, now]);

  const risk = React.useMemo(() => capitalAtRisk(live, window, now), [live, window, now]);

  const rows = React.useMemo(() => {
    return live.filter((batch) => {
      const bucket = expiryWindowOf(batch.expiry_date, now);
      if (bucket === null) return false;
      if (window === "expired") return bucket === "expired";
      return bucket !== "expired" && bucket <= window;
    });
  }, [live, window, now]);

  const overdue = counts.expired;

  return (
    <Section
      title={t("batch.title")}
      action={t("batch.liveBatches", { count: live.length })}
      padded={false}
      className="overflow-hidden"
    >
      <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2.5">
        <div className="flex items-center gap-1.5">
          {WINDOWS.map(({ key, label }) => (
            <button
              key={String(key)}
              type="button"
              onClick={() => setWindow(key)}
              aria-pressed={window === key}
              className={cn(
                "inline-flex h-9 items-center gap-1 rounded-lg border px-2.5 text-[11px] font-semibold transition-colors",
                window === key
                  ? "border-foreground bg-foreground text-background"
                  : "bg-card text-muted-foreground hover:border-foreground/25",
              )}
            >
              {t(label as "batch.d30")}
              <span
                className={cn(
                  "rounded px-1 text-[9.5px] font-bold tabular",
                  window === key ? "bg-background/20" : "bg-muted",
                )}
              >
                {counts[key]}
              </span>
            </button>
          ))}
        </div>
        <div className="ml-auto text-right">
          <p className="text-[9px] font-bold uppercase tracking-wide text-muted-foreground">
            {t("batch.atRisk")}
          </p>
          <p className={cn("text-[14px] font-bold tabular", risk.value > 0 ? "text-destructive" : "text-foreground")}>
            {costVisible ? ugx(risk.value) : "•••"}
          </p>
        </div>
      </div>

      {rows.length === 0 ? (
        <p className="px-3.5 py-6 text-center text-[12px] text-muted-foreground">
          {window === "expired" ? t("batch.noneExpired") : t("batch.none")}
        </p>
      ) : (
        <ul className="divide-y">
          {rows.map((batch) => {
            const row = data.rows.find((r) => r.product.id === batch.product_id);
            const supplier = batch.supplier_id ? data.supplierById.get(batch.supplier_id) : null;
            const days = batch.expiry_date ? daysUntil(batch.expiry_date, now) : null;
            const broken = splitBaseUnits(
              batch.remaining_base_qty,
              (data.unitsByProduct.get(batch.product_id) ?? []).map((u) => u.base_unit_multiplier),
            );
            const unitName = (multiplier: number) =>
              (data.unitsByProduct.get(batch.product_id) ?? []).find(
                (u) => u.base_unit_multiplier === multiplier,
              )?.unit_name ?? `${multiplier} ${row?.product.base_unit ?? ""}`;
            const value = Math.round(batch.remaining_base_qty * batch.buying_cost_per_base_unit);
            const late = days !== null && days < 0;
            return (
              <li key={batch.id} className="flex items-center gap-2 px-3 py-2">
                <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-base">
                  {row?.product.emoji ?? "📦"}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-[12.5px] font-semibold">
                      {row?.product.name ?? t("inv.product")}
                    </span>
                    {late ? (
                      <Badge variant="danger" size="sm">
                        <Skull className="mr-0.5 size-2.5" />
                        {t("batch.expiredBy", { days: Math.abs(days ?? 0) })}
                      </Badge>
                    ) : (
                      <Badge variant={days !== null && days <= 30 ? "warning" : "muted"} size="sm">
                        {days === 0 ? t("inv.expiresToday") : t("inv.expiresIn", { days: days ?? 0 })}
                      </Badge>
                    )}
                  </div>
                  <p className="mt-0.5 truncate text-[10px] text-muted-foreground">
                    {batch.batch_number ? `${batch.batch_number} · ` : ""}
                    {supplier?.name ?? t("inv.noSupplier")}
                    {batch.expiry_date ? ` · ${fmt.dayShort(batch.expiry_date)}` : ""}
                  </p>
                </div>
                <div className="hidden w-32 text-right sm:block">
                  <p className="text-[11px] font-semibold tabular">
                    {broken
                      .slice(0, 2)
                      .map((b) => `${b.packages} × ${unitName(b.multiplier)}`)
                      .join(" · ") || `0 ${row?.product.base_unit ?? ""}`}
                  </p>
                  <p className="text-[9px] text-muted-foreground tabular">
                    {batch.remaining_base_qty.toLocaleString("en-UG")} {row?.product.base_unit}
                  </p>
                </div>
                <div className="w-24 shrink-0 text-right">
                  <p className="text-[12px] font-bold tabular">
                    {costVisible ? ugxPlain(value) : "•••"}
                  </p>
                  <p className="text-[9px] uppercase tracking-wide text-muted-foreground">
                    {t("batch.capital")}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onEditProduct(batch.product_id)}
                  aria-label={t("batch.markdown")}
                  title={t("batch.markdown")}
                  className="flex size-11 shrink-0 items-center justify-center rounded-lg border bg-card text-muted-foreground transition-colors hover:border-warning/50 hover:bg-warning/10 hover:text-warning"
                >
                  <PencilLine className="size-4" />
                </button>
              </li>
            );
          })}
        </ul>
      )}

      <p className="flex items-center gap-1.5 border-t bg-muted/40 px-3 py-1.5 text-[10px] text-muted-foreground">
        <CalendarClock className="size-3" />
        {overdue > 0 ? t("batch.expiredHint", { count: overdue }) : t("batch.hint")}
      </p>
    </Section>
  );
}
