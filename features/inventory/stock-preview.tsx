"use client";

import * as React from "react";
import {
  ArrowDownUp, Boxes, CalendarClock, Lock, Package, PackagePlus, Search, TriangleAlert,
} from "lucide-react";
import { toast } from "sonner";
import { useSession } from "@/components/providers/session-provider";
import { useI18n } from "@/lib/i18n/provider";
import { useStockData } from "@/lib/hooks/use-module-data";
import { ugx, ugxCompact, ugxPlain } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { PageHeader } from "@/components/shell/app-header";
import { StatCard } from "@/components/shared/stat-card";
import { PreviewBadge } from "@/components/shared/section";

type Filter = "all" | "low" | "out" | "expiring";

export function StockPreview() {
  const { t } = useI18n();
  const { branch, can, requirePermission } = useSession();
  const stock = useStockData(branch?.id);
  const [query, setQuery] = React.useState("");
  const [filter, setFilter] = React.useState<Filter>("all");

  const costVisible = can("product.view_cost");

  const rows = React.useMemo(() => {
    if (!stock) return [];
    return stock.rows.filter((row) => {
      const matchesQuery =
        !query ||
        row.product.name.toLowerCase().includes(query.toLowerCase()) ||
        row.product.sku.toLowerCase().includes(query.toLowerCase());
      const matchesFilter =
        filter === "all" ||
        (filter === "low" && row.status === "low") ||
        (filter === "out" && row.status === "out") ||
        (filter === "expiring" && row.product.expiry_tracked);
      return matchesQuery && matchesFilter;
    });
  }, [stock, query, filter]);

  return (
    <div className="space-y-3.5">
      <PageHeader
        title={t("stock.title")}
        subtitle={`${branch?.name ?? ""} · ${t("stock.products")}`}
        action={
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              if (requirePermission("product.create")) toast.info("Product sheet opens with Module 2");
            }}
          >
            <PackagePlus />
            <span className="hidden sm:inline">{t("stock.addProduct")}</span>
          </Button>
        }
      />

      <div className="flex flex-wrap items-center gap-2">
        <PreviewBadge>Module 2 · inventory</PreviewBadge>
        {!costVisible && (
          <span className="inline-flex items-center gap-1 rounded-md bg-muted px-2 py-1 text-[10.5px] font-semibold text-muted-foreground">
            <Lock className="size-3" />
            {t("stock.costLocked")}
          </span>
        )}
      </div>

      <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
        <StatCard
          label={t("stock.stockValue")}
          value={costVisible ? ugx(stock?.stockValue ?? 0) : "•••"}
          hint={costVisible ? undefined : t("stock.costLocked")}
          icon={Boxes}
          tone="brand"
          locked={!costVisible}
        />
        <StatCard label={t("stock.products")} value={String(stock?.skus ?? "—")} hint="SKUs" icon={Package} />
        <StatCard
          label={t("stock.lowStock")}
          value={String(stock?.lowCount ?? "—")}
          hint={t("stock.reorder")}
          icon={TriangleAlert}
          tone="warning"
        />
        <StatCard
          label={t("stock.outOfStock")}
          value={String(stock?.outCount ?? "—")}
          hint={t("stock.expiring", {})}
          icon={CalendarClock}
          tone="danger"
        />
      </div>

      <div className="hax-card overflow-hidden">
        <div className="space-y-2.5 border-b p-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={`${t("common.search")} ${t("stock.products").toLowerCase()}`}
              className="pl-9"
              inputMode="search"
            />
          </div>
          <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 no-scrollbar">
            {(
              [
                ["all", t("common.all")],
                ["low", t("stock.lowStock")],
                ["out", t("stock.outOfStock")],
                ["expiring", t("stock.expiring")],
              ] as [Filter, string][]
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setFilter(key)}
                aria-pressed={filter === key}
                className={cn(
                  "h-8 shrink-0 rounded-lg border px-2.5 text-[11.5px] font-semibold transition-colors",
                  filter === key
                    ? "border-foreground bg-foreground text-background"
                    : "bg-card text-muted-foreground hover:border-foreground/25",
                )}
              >
                {label}
              </button>
            ))}
            <span className="ml-auto hidden shrink-0 items-center gap-1 text-[10.5px] text-muted-foreground sm:inline-flex">
              <ArrowDownUp className="size-3" />
              {rows.length} {t("common.items")}
            </span>
          </div>
        </div>

        {!stock ? (
          <div className="space-y-2 p-3">
            {Array.from({ length: 6 }).map((_, i) => (
              <Skeleton key={i} className="h-14 rounded-lg" />
            ))}
          </div>
        ) : (
          <ul className="divide-y">
            {rows.map((row) => {
              const ratio = Math.min(100, (row.quantity / Math.max(row.reorder_level * 3, 1)) * 100);
              const tone = row.status === "out" ? "danger" : row.status === "low" ? "warning" : "success";
              return (
                <li key={row.product.id} className="flex items-center gap-3 px-3 py-2.5">
                  <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-base">
                    {row.product.emoji ?? "📦"}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-[12.5px] font-semibold leading-tight">{row.product.name}</span>
                      {row.status !== "ok" && (
                        <Badge variant={row.status === "out" ? "danger" : "warning"} size="sm">
                          {row.status === "out" ? t("stock.outOfStock") : t("stock.lowStock")}
                        </Badge>
                      )}
                    </div>
                    <div className="mt-1 flex items-center gap-2">
                      <span className="shrink-0 font-mono text-[9.5px] uppercase text-muted-foreground">
                        {row.product.sku}
                      </span>
                      <div className="flex max-w-[110px] flex-1 items-center gap-1.5">
                        <div className="h-1 flex-1 overflow-hidden rounded-full bg-muted">
                          <div
                            className={cn(
                              "h-full rounded-full",
                              tone === "danger" ? "bg-destructive" : tone === "warning" ? "bg-warning" : "bg-success",
                            )}
                            style={{ width: `${Math.max(ratio, row.quantity > 0 ? 6 : 0)}%` }}
                          />
                        </div>
                        <span className="shrink-0 text-[10px] text-muted-foreground tabular">
                          {row.quantity}
                        </span>
                      </div>
                    </div>
                  </div>
                  <div className="shrink-0 text-right">
                    <div className="text-[12.5px] font-bold tabular">{ugxPlain(row.product.sell_price)}</div>
                    <div className="text-[10px] text-muted-foreground">
                      {costVisible ? (
                        <span className="tabular">cost {ugxCompact(row.product.cost_price)}</span>
                      ) : (
                        <span className="inline-flex items-center gap-0.5">
                          <Lock className="size-2.5" /> cost
                        </span>
                      )}
                    </div>
                  </div>
                </li>
              );
            })}
            {rows.length === 0 && (
              <li className="p-6 text-center text-xs text-muted-foreground">—</li>
            )}
          </ul>
        )}
      </div>

      <div className="flex items-start gap-2 rounded-xl border border-dashed bg-muted/30 p-3 text-[11.5px] leading-relaxed text-muted-foreground">
        <ArrowDownUp className="mt-0.5 size-3.5 shrink-0" />
        <span>
          Every quantity change is written as an immutable <b>stock movement</b> (purchase in, sale out,
          adjustment, damage, expiry write-off). Nothing is ever edited in place, so the audit trail
          always reconciles to the shelf count.
        </span>
      </div>
    </div>
  );
}
