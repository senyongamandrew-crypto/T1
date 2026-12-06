"use client";

import * as React from "react";
import { Mic, Search, ScanLine, X } from "lucide-react";
import { useI18n } from "@/lib/i18n/provider";
import { ugxPlain } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { Category } from "@/types/domain";
import type { PosProduct } from "./use-pos-data";

export function ProductBrowser({
  products,
  categories,
  query,
  onQuery,
  category,
  onCategory,
  onPick,
  onVoice,
  onScan,
}: {
  products: PosProduct[];
  categories: Category[];
  query: string;
  onQuery: (v: string) => void;
  category: string | null;
  onCategory: (v: string | null) => void;
  onPick: (p: PosProduct) => void;
  onVoice: () => void;
  onScan: () => void;
}) {
  const { t } = useI18n();

  const filtered = React.useMemo(() => {
    const q = query.trim().toLowerCase();
    return products.filter((p) => {
      if (category && p.category_id !== category) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        (p.name_lg ?? "").toLowerCase().includes(q) ||
        p.sku.toLowerCase().includes(q) ||
        (p.barcode ?? "").includes(q)
      );
    });
  }, [products, query, category]);

  return (
    <div className="space-y-2.5">
      {/* search + voice + scan ------------------------------------------- */}
      <div className="flex gap-1.5">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <input
            value={query}
            onChange={(e) => onQuery(e.target.value)}
            placeholder={t("pos.search")}
            aria-label={t("pos.search")}
            className="h-11 w-full rounded-xl border-2 border-input bg-card pl-8 pr-8 text-[13px] font-medium placeholder:text-muted-foreground/70 focus-visible:border-foreground/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/30"
          />
          {query && (
            <button
              type="button"
              onClick={() => onQuery("")}
              aria-label={t("common.clear")}
              className="absolute right-1.5 top-1/2 flex size-7 -translate-y-1/2 items-center justify-center rounded-full text-muted-foreground hover:bg-muted"
            >
              <X className="size-3.5" />
            </button>
          )}
        </div>
        <button
          type="button"
          onClick={onVoice}
          className="tap flex h-11 shrink-0 items-center gap-1.5 rounded-xl border-2 border-brand/60 bg-brand/10 px-2.5 text-[11.5px] font-bold text-[#7a5300] transition-colors hover:bg-brand/20 dark:text-brand"
        >
          <Mic className="size-4" />
          <span className="hidden sm:inline">{t("pos.voice")}</span>
        </button>
        <button
          type="button"
          onClick={onScan}
          aria-label={t("sell.scan")}
          className="tap flex size-11 shrink-0 items-center justify-center rounded-xl border-2 border-input bg-card text-muted-foreground transition-colors hover:bg-muted"
        >
          <ScanLine className="size-4" />
        </button>
      </div>

      {/* categories ------------------------------------------------------- */}
      <div className="-mx-0.5 flex gap-1.5 overflow-x-auto px-0.5 pb-0.5 no-scrollbar">
        <Chip active={category === null} onClick={() => onCategory(null)}>
          {t("pos.all")}
        </Chip>
        {categories.map((c) => (
          <Chip key={c.id} active={category === c.id} onClick={() => onCategory(c.id)}>
            <span className="mr-1">{c.emoji}</span>
            {c.name}
          </Chip>
        ))}
      </div>

      {/* grid -------------------------------------------------------------- */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-4">
        {filtered.map((p) => {
          const out = p.track_stock && p.stock <= 0;
          const low = p.track_stock && p.stock > 0 && p.stock <= p.reorder;
          return (
            <button
              key={p.id}
              type="button"
              onClick={() => onPick(p)}
              disabled={out}
              className={cn(
                "group relative flex min-h-[92px] flex-col justify-between rounded-xl border bg-card p-2 text-left transition-all",
                out
                  ? "cursor-not-allowed opacity-55"
                  : "hover:border-brand/60 hover:bg-brand/[0.04] active:scale-[0.98]",
              )}
            >
              <div className="flex items-start justify-between gap-1">
                <span className="text-[19px] leading-none" aria-hidden>
                  {p.emoji ?? "📦"}
                </span>
                {p.track_stock && (
                  <span
                    className={cn(
                      "rounded px-1 py-0.5 text-[9px] font-bold tabular",
                      out
                        ? "bg-destructive/12 text-destructive"
                        : low
                          ? "bg-warning/15 text-warning"
                          : "bg-muted text-muted-foreground",
                    )}
                  >
                    {out ? t("pos.outOfStock") : p.stock}
                  </span>
                )}
              </div>
              <div className="mt-1">
                <div className="line-clamp-2 text-[11.5px] font-semibold leading-tight">{p.name}</div>
                <div className="mt-0.5 font-display text-[13px] font-bold tabular">
                  {ugxPlain(p.sell_price)}
                </div>
              </div>
            </button>
          );
        })}
        {filtered.length === 0 && (
          <div className="col-span-full rounded-xl border border-dashed p-6 text-center text-[12px] text-muted-foreground">
            {t("common.noResults")}
          </div>
        )}
      </div>
    </div>
  );
}

function Chip({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "inline-flex h-8 shrink-0 items-center rounded-full border px-3 text-[11px] font-semibold transition-colors",
        active
          ? "border-foreground/20 bg-foreground text-background"
          : "bg-card text-muted-foreground hover:bg-muted",
      )}
    >
      {children}
    </button>
  );
}
