"use client";

import { AlertCircle, CheckCircle2, Link2, MessageSquareText, Smartphone } from "lucide-react";
import type { LedgersData } from "@/lib/hooks/use-module-data";
import { useI18n } from "@/lib/i18n/provider";
import { timeAgo, ugx } from "@/lib/format";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export function MomoPanel({ data }: { data: LedgersData }) {
  const { t } = useI18n();

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Mini label={t("momo.unmatched")} value={String(data.momoUnmatched)} tone="warning" />
        <Mini label={t("momo.needsReview")} value={String(data.momoNeedsReview)} tone="danger" />
        <Mini label={t("momo.matched")} value={String(data.momoMatched)} tone="success" />
        <Mini label={t("momo.messages")} value={String(data.momo.length)} tone="default" />
      </div>

      <div className="hax-card overflow-hidden">
        <header className="flex items-center justify-between border-b px-3.5 py-2.5">
          <h3 className="flex items-center gap-2 font-display text-[13px] font-bold">
            <MessageSquareText className="size-4 text-muted-foreground" />
            {t("momo.messages")}
          </h3>
          <span className="text-[10.5px] font-semibold text-muted-foreground">
            Parsed on this phone · {ugx(data.momoTotal)}
          </span>
        </header>

        <ul className="divide-y">
          {data.momo.slice(0, 6).map((m) => {
            const statusTone =
              m.status === "matched"
                ? "success"
                : m.status === "needs_review"
                  ? "danger"
                  : m.status === "parsed"
                    ? "warning"
                    : "muted";
            return (
              <li key={m.id} className="px-3.5 py-2.5">
                <div className="flex items-start gap-2.5">
                  <span
                    className={cn(
                      "mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg text-[10px] font-bold",
                      m.provider === "mtn" ? "bg-mtn/25 text-[#6b4e00]" : "bg-airtel/12 text-airtel",
                    )}
                  >
                    {m.provider === "mtn" ? "MTN" : "AIR"}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="truncate text-[12.5px] font-semibold">
                        {m.sender_name ?? "Unknown sender"}
                      </span>
                      <span className="shrink-0 text-[12.5px] font-bold tabular">{ugx(m.amount ?? 0)}</span>
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                      <Badge variant={statusTone as "success"} size="sm">
                        {m.status === "matched" ? t("momo.matched") : m.status === "needs_review" ? t("momo.needsReview") : t("momo.unmatched")}
                      </Badge>
                      <span className="text-[10px] text-muted-foreground">
                        {timeAgo(m.message_at)} · {Math.round(m.confidence * 100)}% parse confidence
                      </span>
                    </div>
                    <p className="mt-1.5 line-clamp-2 rounded-md bg-muted/60 px-2 py-1 font-mono text-[9.5px] leading-relaxed text-muted-foreground">
                      {m.raw_text}
                    </p>
                  </div>
                </div>
                {m.status !== "matched" && (
                  <div className="mt-1.5 flex justify-end">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled
                      title={t("common.comingSoon")}
                      className="h-8 min-h-8 text-[11px]"
                    >
                      <Link2 />
                      {t("momo.match")}
                    </Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </div>

      <div className="flex items-start gap-2 rounded-xl border border-dashed bg-muted/30 p-3 text-[11.5px] leading-relaxed text-muted-foreground">
        <Smartphone className="mt-0.5 size-3.5 shrink-0" />
        <span>
          The MoMo agent SMS is parsed on-device into <b>amount, sender, transaction id and balance</b>,
          then matched to the sale it paid for. Unmatched money is money the shop cannot yet prove it owns.
        </span>
      </div>

      <div className="flex gap-2">
        <div className="flex flex-1 items-center gap-2 rounded-lg border bg-success/8 px-2.5 py-2 text-[11px] text-success">
          <CheckCircle2 className="size-3.5" /> {data.momoMatched} auto-matched
        </div>
        <div className="flex flex-1 items-center gap-2 rounded-lg border bg-warning/8 px-2.5 py-2 text-[11px] text-warning">
          <AlertCircle className="size-3.5" /> {data.momoUnmatched + data.momoNeedsReview} to review
        </div>
      </div>
    </div>
  );
}

function Mini({ label, value, tone }: { label: string; value: string; tone: "default" | "warning" | "danger" | "success" }) {
  const toneClass = {
    default: "text-foreground",
    warning: "text-warning",
    danger: "text-destructive",
    success: "text-success",
  }[tone];
  return (
    <div className="hax-card p-2.5">
      <div className={cn("font-display text-lg font-bold leading-none tabular", toneClass)}>{value}</div>
      <div className="mt-1 line-clamp-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
        {label}
      </div>
    </div>
  );
}
