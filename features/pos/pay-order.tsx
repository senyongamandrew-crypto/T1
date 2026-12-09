"use client";

/**
 * The buyer's side of an escrow order — what opens when a customer taps the
 * pay link the shop sent on Instagram, TikTok or WhatsApp.
 *
 * It shows exactly four things: who the money is going to, what it is for, how
 * much is held, and one instruction — type the six-digit PIN only when the goods
 * are in your hands. The PIN confirmation is the release: it writes the merchant
 * payment, marks the sale paid and lands the money in the shop's ledger.
 *
 * Honest limitation, stated on the page rather than hidden: this app is
 * offline-first, so an order is resolved from the device it was created on. The
 * shop shows this screen to the buyer, or the rider opens it on the shop's phone
 * at the door. Nothing here pretends to be a server that can see every shop's
 * escrow.
 */

import * as React from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { CheckCircle2, KeyRound, Loader2, ShieldCheck, TriangleAlert, Truck } from "lucide-react";
import { getDb } from "@/lib/db";
import { confirmEscrowDelivery, PosError } from "@/lib/db/pos";
import { useSession } from "@/components/providers/session-provider";
import { useI18n } from "@/lib/i18n/provider";
import { useFormat } from "@/lib/i18n/format";
import { ugx } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import type { EscrowTransaction, Sale, SaleItem } from "@/types/domain";

type PayState =
  | { kind: "missing" }
  | {
      kind: "ready";
      escrow: EscrowTransaction;
      shopName: string;
      branchName: string;
      sale: Sale | null;
      items: SaleItem[];
    };

export function PayOrder({ businessId, orderRef }: { businessId: string; orderRef: string }) {
  const { t } = useI18n();
  const fmt = useFormat();
  const { staff, role, ready } = useSession();
  const [pin, setPin] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [justReleased, setJustReleased] = React.useState(false);

  const state = useLiveQuery<PayState | null>(async () => {
    const db = getDb();
    const escrow = await db.escrow_transactions
      .where("order_ref")
      .equals(orderRef)
      .filter((e) => e.business_id === businessId)
      .first();
    if (!escrow) return { kind: "missing" };
    const shop = await db.businesses.get(businessId);
    const row = await db.branches.get(escrow.branch_id);
    const sale = escrow.sale_id ? ((await db.sales.get(escrow.sale_id)) ?? null) : null;
    const items = sale ? await db.sale_items.where("sale_id").equals(sale.id).toArray() : [];
    return {
      kind: "ready",
      escrow,
      shopName: shop?.name ?? "",
      branchName: row?.name ?? "",
      sale,
      items,
    };
  }, [businessId, orderRef]);

  async function release() {
    if (!state || state.kind !== "ready" || !staff) return;
    setBusy(true);
    setError(null);
    try {
      await confirmEscrowDelivery({
        ctx: {
          business_id: state.escrow.business_id,
          branch_id: state.escrow.branch_id,
          staff,
          role,
        },
        escrow: state.escrow,
        pin,
        confirmedBy: "buyer",
      });
      setJustReleased(true);
      setPin("");
    } catch (err) {
      setError(err instanceof PosError ? err.message : t("pay.wrongPin"));
    } finally {
      setBusy(false);
    }
  }

  if (!state) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-muted/30 p-6">
        <Loader2 className="size-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (state.kind === "missing") {
    return (
      <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-3 p-6">
        <span className="flex size-11 items-center justify-center rounded-full bg-warning/15 text-warning">
          <TriangleAlert className="size-5" />
        </span>
        <h1 className="font-display text-[20px] font-bold leading-tight">{t("pay.missing")}</h1>
        <p className="text-[12.5px] leading-snug text-muted-foreground">{t("pay.missingHint")}</p>
        <p className="rounded-lg border bg-card px-3 py-2 font-mono text-[11px] text-muted-foreground">
          {orderRef}
        </p>
      </main>
    );
  }

  const { escrow, shopName, branchName, sale, items } = state;
  const released = escrow.status === "released" || justReleased;
  const total = escrow.amount;

  return (
    <main className="mx-auto min-h-dvh w-full max-w-md bg-background">
      {/* who is being paid ------------------------------------------------ */}
      <header className="border-b px-4 pb-3 pt-5">
        <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-muted-foreground">
          {t("pay.heldBy")}
        </p>
        <h1 className="mt-0.5 font-display text-[20px] font-bold leading-tight">{shopName}</h1>
        <p className="mt-0.5 text-[11px] text-muted-foreground">
          {branchName} · {t("pay.order")} {escrow.order_ref}
        </p>
      </header>

      <div className="space-y-3 p-4">
        {/* the money ----------------------------------------------------- */}
        <div
          className={cn(
            "rounded-lg border p-3",
            released ? "border-success/40 bg-success/[0.07]" : "border-info/40 bg-info/[0.06]",
          )}
        >
          <div className="flex items-center gap-1.5">
            {released ? (
              <CheckCircle2 className="size-4 text-success" />
            ) : (
              <ShieldCheck className="size-4 text-info" />
            )}
            <span
              className={cn(
                "text-[10px] font-bold uppercase tracking-[0.14em]",
                released ? "text-success" : "text-info",
              )}
            >
              {released ? t("pay.released") : t("pay.inEscrow")}
            </span>
          </div>
          <p className="mt-1 font-display text-[30px] font-bold leading-none tabular">{ugx(total)}</p>
          <p className="mt-1 text-[11px] leading-snug text-muted-foreground">
            {released
              ? t("pay.releasedHint", { shop: shopName })
              : t("pay.heldHint", { shop: shopName })}
          </p>
        </div>

        {/* what it is for ------------------------------------------------ */}
        <section className="rounded-lg border">
          <h2 className="border-b px-3 py-1.5 text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
            {t("pay.items")}
          </h2>
          {items.length === 0 ? (
            <p className="px-3 py-3 text-[12px] text-muted-foreground">{t("pay.orderSummary")}</p>
          ) : (
            <ul className="divide-y">
              {items.map((item) => (
                <li key={item.id} className="flex items-baseline gap-2 px-3 py-1.5 text-[12px]">
                  <span className="min-w-0 flex-1 truncate">
                    {item.quantity} × {item.product_name}
                    {item.unit_name && item.base_unit_multiplier > 1 && (
                      <span className="text-muted-foreground"> · {item.unit_name}</span>
                    )}
                  </span>
                  <span className="shrink-0 tabular">{ugx(item.line_total)}</span>
                </li>
              ))}
            </ul>
          )}
          <div className="flex items-center justify-between border-t px-3 py-2">
            <span className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground">
              {t("common.total")}
            </span>
            <span className="font-display text-[15px] font-bold tabular">{ugx(sale?.total ?? total)}</span>
          </div>
        </section>

        {/* buyer + courier ----------------------------------------------- */}
        <section className="space-y-1 rounded-lg border px-3 py-2.5 text-[12px]">
          <div className="flex justify-between gap-3">
            <span className="text-muted-foreground">{t("pay.buyer")}</span>
            <span className="truncate font-semibold">{escrow.buyer_name}</span>
          </div>
          {escrow.courier && (
            <div className="flex justify-between gap-3">
              <span className="flex items-center gap-1 text-muted-foreground">
                <Truck className="size-3" />
                {t("pay.courier")}
              </span>
              <span className="truncate font-semibold">{escrow.courier}</span>
            </div>
          )}
          {escrow.delivery_note && (
            <p className="border-t pt-1.5 text-[11px] leading-snug text-muted-foreground">
              {escrow.delivery_note}
            </p>
          )}
        </section>

        {/* the release --------------------------------------------------- */}
        {released ? (
          <div className="rounded-lg border border-success/40 bg-success/[0.07] p-3">
            <p className="text-[12px] font-semibold text-success">{t("pay.done")}</p>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              {escrow.released_at ? fmt.dateTime(escrow.released_at) : ""}
              {escrow.confirmed_by ? ` · ${escrow.confirmed_by}` : ""}
            </p>
          </div>
        ) : (
          <div className="rounded-lg border p-3">
            <Label htmlFor="pay-pin" className="flex items-center gap-1.5 text-[12px]">
              <KeyRound className="size-3.5" />
              {t("pay.pin")}
            </Label>
            <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">{t("pay.pinHint")}</p>
            <Input
              id="pay-pin"
              value={pin}
              onChange={(e) => {
                setPin(e.target.value.replace(/\D/g, "").slice(0, 6));
                if (error) setError(null);
              }}
              inputMode="numeric"
              autoComplete="one-time-code"
              placeholder="••••••"
              className={cn(
                "mt-2 h-14 text-center font-display text-[24px] tracking-[0.35em] tabular",
                error && "border-destructive/60",
              )}
            />
            {error && (
              <p className="mt-1.5 flex items-start gap-1 rounded bg-destructive/10 px-2 py-1 text-[11px] font-semibold text-destructive">
                <TriangleAlert className="mt-px size-3 shrink-0" />
                {error}
              </p>
            )}
            <Button
              onClick={() => void release()}
              disabled={pin.length !== 6 || busy || !ready}
              className="mt-2 w-full gap-1.5"
              size="lg"
            >
              {busy ? <Loader2 className="size-4 animate-spin" /> : <ShieldCheck className="size-4" />}
              {t("pay.confirm")}
            </Button>
            <p className="mt-2 text-center text-[10px] leading-snug text-muted-foreground">
              {t("pay.safe")}
            </p>
          </div>
        )}
      </div>

      <footer className="px-4 pb-6 text-center text-[10px] text-muted-foreground">
        {t("receipt.poweredBy")}
      </footer>
    </main>
  );
}
