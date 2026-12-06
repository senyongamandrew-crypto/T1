"use client";

import { Bike, Lock, PackageCheck, ShieldCheck, TriangleAlert } from "lucide-react";
import type { LedgersData } from "@/lib/hooks/use-module-data";
import { useI18n } from "@/lib/i18n/provider";
import { timeAgo, ugx } from "@/lib/format";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export function EscrowPanel({ data }: { data: LedgersData }) {
  const { t } = useI18n();

  return (
    <div className="space-y-3">
      <div className="relative overflow-hidden rounded-xl border border-background/10 bg-ink p-3.5 text-background">
        <div className="absolute -right-8 -top-8 size-28 rounded-full bg-brand/20 blur-2xl" aria-hidden />
        <div className="relative flex items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.14em] text-background/55">
              <ShieldCheck className="size-3.5" /> {t("escrow.protected")}
            </div>
            <div className="mt-1.5 font-display text-2xl font-bold leading-none tabular">
              {ugx(data.escrowHeldAmount)}
            </div>
            <div className="mt-1 text-[11px] text-background/60">
              {data.escrowHeld} {t("escrow.held").toLowerCase()} · released on delivery PIN
            </div>
          </div>
          <span className="rounded-lg bg-background/10 px-2 py-1 text-[10px] font-bold uppercase tracking-wide text-background/80">
            {data.escrow.length} orders
          </span>
        </div>
      </div>

      <div className="space-y-2">
        {data.escrow.map((e) => {
          const tone =
            e.status === "released" ? "success" : e.status === "disputed" ? "danger" : e.status === "held" ? "info" : "muted";
          return (
            <article key={e.id} className="hax-card p-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-[12.5px] font-bold">{e.buyer_name}</span>
                    <Badge variant={tone as "success"} size="sm">{t(`escrow.${e.status}` as "escrow.held")}</Badge>
                  </div>
                  <div className="mt-0.5 text-[10.5px] text-muted-foreground">
                    {e.buyer_phone} · {timeAgo(e.held_at)}
                  </div>
                </div>
                <div className="shrink-0 text-right">
                  <div className="text-[13px] font-bold tabular">{ugx(e.amount)}</div>
                  <div className="text-[10px] text-muted-foreground tabular">fee {ugx(e.fee)}</div>
                </div>
              </div>

              <p className="mt-1.5 line-clamp-2 rounded-md bg-muted/50 px-2 py-1 text-[10.5px] leading-relaxed text-muted-foreground">
                {e.delivery_note}
              </p>

              <div className="mt-2 flex items-center gap-2">
                <span className="inline-flex items-center gap-1 text-[10px] font-medium text-muted-foreground">
                  <Bike className="size-3" /> {e.courier}
                </span>
                <span className="ml-auto inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] font-bold">
                  <Lock className="size-2.5" /> {e.release_code_hint}
                </span>
                {e.status === "held" && (
                  <Button size="sm" variant="outline" disabled className="h-7 min-h-7 text-[10.5px]" title={t("common.comingSoon")}>
                    <PackageCheck className="size-3" />
                    {t("escrow.release")}
                  </Button>
                )}
              </div>

              {e.dispute_reason && (
                <div className={cn("mt-2 flex items-start gap-1.5 rounded-md bg-destructive/8 px-2 py-1.5 text-[10.5px] leading-snug text-destructive")}>
                  <TriangleAlert className="mt-0.5 size-3 shrink-0" />
                  {e.dispute_reason}
                </div>
              )}
            </article>
          );
        })}
      </div>

      <p className="rounded-xl border border-dashed bg-muted/30 p-3 text-[11.5px] leading-relaxed text-muted-foreground">
        Escrow protects social-commerce orders: the buyer's money is held by Hax until the buyer
        confirms delivery with a 4-digit PIN. Disputes freeze the release until a Manager decides.
      </p>
    </div>
  );
}
