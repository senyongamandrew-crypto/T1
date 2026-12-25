"use client";

/**
 * The phone-number lookup on the till.
 *
 * A Ugandan loyalty programme is a phone number, because that is the only thing
 * a customer reliably has on them and the only thing a cashier can type in four
 * seconds. So the bar is one input: type `0772…`, and the counter sees the name,
 * the points and what they are worth — before the bill is rung up.
 *
 * Two things it will not do:
 *   · invent a customer — a number nobody has bought on shows "no points here",
 *     and the till still sells to them;
 *   · show a balance it has not swept. Points that outlived the shop's policy are
 *     expired on lookup (an `EXPIRE` row), so the number on the bar is the number
 *     the till will honour.
 */
import * as React from "react";
import Link from "next/link";
import { ArrowRight, History, Search, Sparkles, UserRoundCheck, X } from "lucide-react";
import { useSession } from "@/components/providers/session-provider";
import { useI18n } from "@/lib/i18n/provider";
import { ugx } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/input";
import { lookupLoyalty, sweepExpiredPoints } from "@/lib/db/loyalty";
import type { Customer, LoyaltyConfig } from "@/types/domain";
import { LoyaltyHistorySheet } from "./loyalty-history-sheet";

export type LoyaltyCustomer = { customer: Customer; balance: number };

export function LoyaltyBar({
  config,
  customer,
  onCustomer,
  className,
}: {
  /** The branch rules. Null means the shop has not configured the programme. */
  config: LoyaltyConfig | null | undefined;
  customer: LoyaltyCustomer | null;
  onCustomer: (value: LoyaltyCustomer | null) => void;
  className?: string;
}) {
  const { t } = useI18n();
  const { business, branch, staff, role } = useSession();
  const [phone, setPhone] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [missed, setMissed] = React.useState(false);
  const [historyOpen, setHistoryOpen] = React.useState(false);

  const value = Math.max(1, Math.round(config?.redeem_value_ugx ?? 50));

  // Switched on, but the shop has never written its rules: say so and point at
  // the form, rather than inventing an earn rate on the way to a sale.
  if (config === null) {
    return (
      <div className={cn("flex flex-wrap items-center gap-1.5 rounded-md border border-dashed px-2.5 py-1.5", className)}>
        <Sparkles className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 text-[10.5px] leading-snug text-muted-foreground">
          {t("loyalty.setup")}
        </span>
        <Link
          href="/settings"
          className="inline-flex shrink-0 items-center gap-1 rounded-md border px-2 py-1 text-[10px] font-bold uppercase tracking-wide text-foreground hover:bg-muted"
        >
          {t("loyalty.setupCta")}
          <ArrowRight className="size-3" />
        </Link>
      </div>
    );
  }
  if (config === undefined) return null;

  async function find() {
    if (!business?.id) return;
    const digits = phone.replace(/[^\d]/g, "");
    if (digits.length < 9) return;
    setBusy(true);
    setMissed(false);
    try {
      const found = await lookupLoyalty({
        businessId: business.id,
        phone: digits,
        redeemValueUgx: value,
        minRedeemPoints: config?.min_redeem_points,
      });
      if (!found) {
        onCustomer(null);
        setMissed(true);
        return;
      }
      let balance = found.balance;
      // Retire what has outlived the policy before showing it, so the counter
      // never quotes a number the till will refuse a minute later.
      if (config && business && branch && staff && config.expiry_days) {
        const sweep = await sweepExpiredPoints({
          ctx: {
            business_id: business.id,
            branch_id: branch.id,
            staff: { id: staff.id, full_name: staff.full_name },
            role: role ?? staff.role,
          },
          customer: { id: found.customer.id, name: found.customer.name },
          config,
        });
        balance = sweep.balance;
      }
      onCustomer({ customer: found.customer, balance });
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className={cn("flex flex-wrap items-center gap-1.5", className)}>
        <div className="relative min-w-[160px] flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={phone}
            onChange={(event) => {
              setPhone(event.target.value);
              setMissed(false);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void find();
              }
            }}
            inputMode="tel"
            placeholder={t("loyalty.phonePlaceholder")}
            aria-label={t("loyalty.phone")}
            className="h-9 pl-8 font-mono text-[12px] tabular"
          />
        </div>
        <button
          type="button"
          onClick={() => void find()}
          disabled={busy || phone.replace(/[^\d]/g, "").length < 9}
          className="h-9 shrink-0 rounded-md border bg-card px-2.5 text-[11px] font-bold uppercase tracking-wide text-muted-foreground hover:bg-muted disabled:opacity-40"
        >
          {t("loyalty.find")}
        </button>

        {customer ? (
          <span className="flex min-w-0 items-center gap-1.5 rounded-md border border-brand/30 bg-brand-soft px-2 py-1">
            <UserRoundCheck className="size-3.5 shrink-0 text-brand-ink" />
            <span className="min-w-0">
              <span className="block max-w-[120px] truncate text-[11px] font-bold text-brand-ink">
                {customer.customer.name}
              </span>
              <span className="block text-[9.5px] font-semibold uppercase tracking-wide text-brand-ink/80">
                {customer.balance} {t("loyalty.pts")} · {ugx(customer.balance * value)}
              </span>
            </span>
            <button
              type="button"
              onClick={() => setHistoryOpen(true)}
              aria-label={t("loyalty.history")}
              title={t("loyalty.history")}
              className="flex size-6 shrink-0 items-center justify-center rounded text-brand-ink hover:bg-brand/15"
            >
              <History className="size-3.5" />
            </button>
            <button
              type="button"
              onClick={() => {
                onCustomer(null);
                setPhone("");
              }}
              aria-label={t("common.clear")}
              title={t("common.clear")}
              className="flex size-6 shrink-0 items-center justify-center rounded text-brand-ink hover:bg-brand/15"
            >
              <X className="size-3.5" />
            </button>
          </span>
        ) : missed ? (
          <span className="text-[10px] font-semibold text-muted-foreground">
            {t("loyalty.notFound")}
          </span>
        ) : (
          <span className="flex items-center gap-1 text-[10px] text-muted-foreground">
            <Sparkles className="size-3" />
            {t("loyalty.hint")}
          </span>
        )}
      </div>

      <LoyaltyHistorySheet
        open={historyOpen}
        onOpenChange={setHistoryOpen}
        customer={customer?.customer ?? null}
        redeemValueUgx={value}
      />
    </>
  );
}
