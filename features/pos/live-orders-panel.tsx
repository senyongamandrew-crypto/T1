"use client";

/**
 * Live orders — the waiter's board, inside the Sell screen.
 *
 * A guest's phone writes an order; this is where a human sees it. The panel is
 * deliberately one screen deep: filter, read the card, press the one button that
 * is true for that status. There is no second list of tables to cross-reference
 * and no modal to dismiss before a plate can move.
 *
 * Four rules it keeps, because a queue is where a restaurant loses money:
 *
 *   · **the clock is arithmetic**, from `sent_at` on every tick — a reload does
 *     not reset a customer's wait, and a ready plate stops counting;
 *   · **the subtotal is the slip's**, not the table's, so two rounds on Table 4
 *     are two honest prices;
 *   · **a refusal is a sentence**, typed once, shown on the guest's phone and
 *     voiding the lines so the order cannot be billed by accident;
 *   · **payment is the till's job** — *Send to till / Pay* hands the exact lines
 *     to the cart; this panel never takes money itself.
 */
import * as React from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { Bell, ChefHat, Clock, Loader2, Phone, ShoppingCart, UtensilsCrossed, X } from "lucide-react";
import { toast } from "sonner";
import { useSession } from "@/components/providers/session-provider";
import { useI18n } from "@/lib/i18n/provider";
import { ugx } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { EmptyState } from "@/components/shared/bits";
import { can } from "@/lib/rbac";
import { formatWait, slipSeconds, waitBand } from "@/lib/orders/pass";
import { LIVE_FILTERS, liveCounts, matchesLiveFilter, rejectProblem, type LiveFilter, type LiveOrderCard } from "@/lib/orders/live";
import { advanceSlip, PassError, type PassCtx } from "@/lib/db/order-slips";
import { liveOrders, rejectGuestOrder } from "@/lib/db/orders";
import type { OrderSlipStatus } from "@/types/domain";

/** The badge on the Sell header, without rendering a board. */
export function useLiveOrderBadge(branchId: string | undefined): number {
  const cards = useLiveQuery(async () => (branchId ? liveOrders(branchId) : []), [branchId]);
  return React.useMemo(
    () => (cards ?? []).filter((card) => card.status === "NEW" || card.status === "READY").length,
    [cards],
  );
}

const FILTER_LABEL: Record<LiveFilter, "live.all" | "live.new" | "live.preparing" | "live.ready" | "live.completed"> = {
  all: "live.all",
  new: "live.new",
  preparing: "live.preparing",
  ready: "live.ready",
  completed: "live.completed",
};

export function LiveOrdersPanel({ onSendToTill }: { onSendToTill: (card: LiveOrderCard) => void }) {
  const { t } = useI18n();
  const { business, branch, staff, role } = useSession();
  const [filter, setFilter] = React.useState<LiveFilter>("all");
  const [now, setNow] = React.useState(() => new Date().toISOString());
  const [busy, setBusy] = React.useState<string | null>(null);
  const [rejecting, setRejecting] = React.useState<LiveOrderCard | null>(null);

  const cards = useLiveQuery(
    async () => (branch?.id ? liveOrders(branch.id) : []),
    [branch?.id],
  );

  const live = React.useMemo(() => (cards ?? []).filter((card) => matchesLiveFilter(card.status, filter)), [cards, filter]);
  const counts = React.useMemo(() => liveCounts(cards ?? []), [cards]);

  // A clock that only redraws arithmetic from timestamps: nothing is counted in
  // state, so a locked phone that wakes up shows the true wait, not the old one.
  const ticking = (cards ?? []).some((card) => card.status === "NEW" || card.status === "PREPARING");
  React.useEffect(() => {
    if (!ticking) return;
    const id = window.setInterval(() => setNow(new Date().toISOString()), 1000);
    return () => window.clearInterval(id);
  }, [ticking]);

  const ctx: PassCtx | null =
    business && branch && staff
      ? { business_id: business.id, branch_id: branch.id, staff: { id: staff.id, full_name: staff.full_name }, role }
      : null;
  const canAct = can(role, "sale.create");

  async function move(card: LiveOrderCard, to: Exclude<OrderSlipStatus, "PENDING" | "VOIDED">) {
    if (!ctx || !canAct) return;
    setBusy(card.slip.id);
    try {
      await advanceSlip({ ctx, slipId: card.slip.id, to });
    } catch (error) {
      toast.error(error instanceof PassError ? error.message : t("err.save"));
    } finally {
      setBusy(null);
    }
  }

  if (!branch) return null;

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 no-scrollbar">
        {LIVE_FILTERS.map((key) => (
          <button
            key={key}
            type="button"
            onClick={() => setFilter(key)}
            aria-pressed={filter === key}
            className={cn(
              "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-[11.5px] font-semibold transition-colors",
              filter === key
                ? "border-foreground bg-foreground text-background"
                : "bg-card text-muted-foreground hover:border-foreground/25",
            )}
          >
            {t(FILTER_LABEL[key])}
            <span
              className={cn(
                "rounded px-1 text-[9.5px] font-bold tabular",
                filter === key ? "bg-background/20" : "bg-muted",
              )}
            >
              {counts[key]}
            </span>
          </button>
        ))}
      </div>

      {live.length === 0 ? (
        <EmptyState
          icon={Bell}
          title={t("live.empty")}
          description={t("live.emptyBody")}
        />
      ) : (
        <ul className="space-y-2">
          {live.map((card) => (
            <OrderCard
              key={card.slip.id}
              card={card}
              now={now}
              busy={busy === card.slip.id}
              canAct={canAct}
              canReject={can(role, "sale.create")}
              onAccept={() => void move(card, "PREPARING")}
              onReady={() => void move(card, "READY")}
              onServed={() => void move(card, "SERVED")}
              onReject={() => setRejecting(card)}
              onToTill={() => onSendToTill(card)}
            />
          ))}
        </ul>
      )}

      <RejectDialog
        card={rejecting}
        onOpenChange={(next) => {
          if (!next) setRejecting(null);
        }}
        onRejected={() => setRejecting(null)}
        ctx={ctx}
      />
    </div>
  );
}

function OrderCard({
  card,
  now,
  busy,
  canAct,
  canReject,
  onAccept,
  onReady,
  onServed,
  onReject,
  onToTill,
}: {
  card: LiveOrderCard;
  now: string;
  busy: boolean;
  canAct: boolean;
  canReject: boolean;
  onAccept: () => void;
  onReady: () => void;
  onServed: () => void;
  onReject: () => void;
  onToTill: () => void;
}) {
  const { t } = useI18n();
  const frozen = card.slip.status === "READY" ? card.slip.ready_at : card.slip.status === "SERVED" ? card.slip.served_at : null;
  const seconds = slipSeconds(card.slip.sent_at, now, frozen);
  const band = waitBand(card.slip.sent_at, now, card.slip.status, frozen);

  const badge =
    card.status === "NEW"
      ? { label: t("live.statusNew"), className: "bg-brand/10 text-brand" }
      : card.status === "PREPARING"
        ? { label: t("live.statusPreparing"), className: "bg-warning/15 text-warning" }
        : card.status === "READY"
          ? { label: t("live.statusReady"), className: "bg-success/15 text-success" }
          : card.status === "SERVED"
            ? { label: t("live.statusServed"), className: "bg-muted text-muted-foreground" }
            : { label: t("live.statusRejected"), className: "bg-destructive/10 text-destructive" };

  return (
    <li
      className={cn(
        "rounded-lg border bg-card",
        band === "late" && "border-destructive/50",
        band === "warm" && "border-warning/50",
      )}
    >
      <div className="flex items-start gap-2 border-b px-3 py-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[13px] font-bold">{t("live.order")} #{card.slip.order_number}</span>
            <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-semibold">
              {t("live.table")} {card.slip.tab_code}
            </span>
            <span className={cn("rounded px-1.5 py-0.5 text-[9.5px] font-bold uppercase tracking-wide", badge.className)}>
              {badge.label}
            </span>
            {card.paid ? (
              <span
                title={t("live.paid")}
                className="rounded bg-success/15 px-1.5 py-0.5 text-[9.5px] font-bold uppercase tracking-wide text-success"
              >
                {t("live.statusPaid")}
              </span>
            ) : null}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-[10.5px] text-muted-foreground">
            <span className="inline-flex items-center gap-1 tabular">
              <Clock className="size-3" aria-hidden />
              {formatWait(seconds)}
            </span>
            <span>{t("live.items", { count: card.count })}</span>
            {card.from_guest ? (
              <span className="inline-flex items-center gap-1" title={t("live.guest")}>
                <Phone className="size-3" aria-hidden />
                {card.guest_name ?? t("pub.order.guest")}
              </span>
            ) : null}
            {card.guest_phone ? (
              <a href={`tel:${card.guest_phone}`} className="inline-flex items-center gap-1 tabular underline-offset-2 hover:underline">
                {t("live.phone")}: {card.guest_phone}
              </a>
            ) : null}
          </div>
        </div>
        <span className="shrink-0 text-[13px] font-bold tabular">{ugx(card.total)}</span>
      </div>

      <ul className="divide-y px-3">
        {card.lines.map(({ item, line }) => (
          <li key={item.id} className="py-1.5">
            <div className="flex items-baseline justify-between gap-2">
              <span className="min-w-0 truncate text-[12px] font-semibold">
                {item.qty} × {item.product_name}
              </span>
              {line ? (
                <span className="shrink-0 text-[11px] text-muted-foreground tabular">
                  {ugx(line.unit_price * item.qty)}
                </span>
              ) : null}
            </div>
            {item.modifiers.length > 0 ? (
              <p className="mt-0.5 pl-3 text-[10.5px] leading-snug text-muted-foreground">
                {item.modifiers.join(" · ")}
              </p>
            ) : null}
            {line?.note ? (
              <p className="mt-0.5 pl-3 text-[10.5px] leading-snug text-warning">{line.note}</p>
            ) : null}
          </li>
        ))}
      </ul>

      {card.note ? (
        <p className="mx-3 mb-2 rounded-md bg-muted/60 px-2 py-1 text-[10.5px] leading-snug">
          <span className="font-bold uppercase tracking-wide text-muted-foreground">{t("live.note")}: </span>
          {card.note}
        </p>
      ) : null}

      {card.status === "REJECTED" && card.slip.void_reason ? (
        <p className="mx-3 mb-2 text-[10.5px] leading-snug text-destructive">{card.slip.void_reason}</p>
      ) : null}

      <div className="flex flex-wrap items-center gap-1.5 border-t px-3 py-2">
        {card.status === "NEW" ? (
          <>
            <Button size="sm" disabled={busy || !canAct} onClick={onAccept} className="gap-1.5">
              {busy ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <ChefHat className="size-3.5" aria-hidden />}
              {t("live.accept")}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={busy || !canReject}
              onClick={onReject}
              className="gap-1.5 text-destructive"
            >
              <X className="size-3.5" aria-hidden />
              {t("live.reject")}
            </Button>
          </>
        ) : null}

        {card.status === "PREPARING" ? (
          <Button size="sm" disabled={busy || !canAct} onClick={onReady} className="gap-1.5">
            <ChefHat className="size-3.5" aria-hidden />
            {t("live.markReady")}
          </Button>
        ) : null}

        {card.status === "READY" ? (
          <>
            <Button size="sm" variant="outline" disabled={busy || !canAct} onClick={onServed} className="gap-1.5">
              <UtensilsCrossed className="size-3.5" aria-hidden />
              {t("live.served")}
            </Button>
            <Button size="sm" disabled={busy || !canAct || card.paid} onClick={onToTill} className="gap-1.5">
              <ShoppingCart className="size-3.5" aria-hidden />
              {t("live.toTill")}
            </Button>
          </>
        ) : null}

        {card.status === "SERVED" && !card.paid ? (
          <Button size="sm" disabled={busy || !canAct} onClick={onToTill} className="gap-1.5">
            <ShoppingCart className="size-3.5" aria-hidden />
            {t("live.toTill")}
          </Button>
        ) : null}
      </div>
    </li>
  );
}

function RejectDialog({
  card,
  onOpenChange,
  onRejected,
  ctx,
}: {
  card: LiveOrderCard | null;
  onOpenChange: (open: boolean) => void;
  onRejected: () => void;
  ctx: PassCtx | null;
}) {
  const { t } = useI18n();
  const [reason, setReason] = React.useState("");
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    if (card) setReason("");
  }, [card]);

  async function refuse() {
    if (!card || !ctx) return;
    if (rejectProblem(reason)) {
      toast.error(t("live.reasonTooShort"));
      return;
    }
    setBusy(true);
    try {
      await rejectGuestOrder({ ctx, slipId: card.slip.id, reason });
      onRejected();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("err.save"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={Boolean(card)} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>{t("live.rejectTitle")}</DialogTitle>
          <DialogDescription>
            {card ? `#${card.slip.order_number} · ${card.slip.tab_code}` : null}
          </DialogDescription>
        </DialogHeader>
        <p className="mt-2 text-[11.5px] leading-snug text-muted-foreground">{t("live.rejectHint")}</p>
        <Input
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          maxLength={120}
          autoFocus
          placeholder={t("live.rejectPlaceholder")}
          className="mt-2 h-11"
          aria-label={t("live.rejectTitle")}
        />
        <div className="mt-3 flex items-center justify-end gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button variant="destructive" disabled={busy} onClick={() => void refuse()}>
            {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
            {t("live.rejectConfirm")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
