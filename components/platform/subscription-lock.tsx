"use client";

/**
 * The renewal lock.
 *
 * A suspended (or trial-expired, or long past-due) shop can still *see* every
 * row it ever wrote, but cannot write a new one. That is the whole design: a
 * lockout that hides a trader's books is indistinguishable from losing them, and
 * nobody renews a product that appears to have eaten their shop.
 *
 * The screen therefore does three things, in this order:
 *   1. says exactly why the till is closed, and that nothing was deleted;
 *   2. shows the money — arrears and period — in whole shillings;
 *   3. gives one clear way to pay (mobile money) and one way to get help.
 */
import * as React from "react";
import Link from "next/link";
import { AlertTriangle, CheckCircle2, Clock, HandCoins, Info, LifeBuoy, Lock, MessageSquare } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input, Label } from "@/components/ui/input";

import { useI18n } from "@/lib/i18n/provider";
import { useFormat } from "@/lib/i18n/format";
import { usePlatform } from "@/components/providers/platform-provider";
import { ugx } from "@/lib/format";
import { cn } from "@/lib/utils";
import { isValidUgandanPhone } from "@/lib/db/pos";
import { lockMessageKey } from "@/lib/platform/access";
import { PLAN_META } from "@/lib/domain";
import { useSession } from "@/components/providers/session-provider";
import type { BillingMethod } from "@/types/domain";

const PROVIDERS: { method: BillingMethod; labelKey: "platform.mtn" | "platform.airtel"; ussd: string }[] = [
  { method: "mtn_momo", labelKey: "platform.mtn", ussd: "*165#" },
  { method: "airtel_money", labelKey: "platform.airtel", ussd: "*185#" },
];

function useLockCopy() {
  const { access } = usePlatform();
  const { t } = useI18n();
  const bodyKey = lockMessageKey(access.lockReason);
  return {
    title: access.lockReason === "trial_expired" ? t("platform.lockedTitleTrial") : t("platform.lockedTitle"),
    body: t(bodyKey),
  };
}

/**
 * Full-page variant: used where the shop would otherwise be selling (the till,
 * and the shell when the lock is new). It still links back to the books.
 */
export function SubscriptionLockScreen({ showBooksLink = true }: { showBooksLink?: boolean }) {
  const copy = useLockCopy();
  const { t } = useI18n();
  return (
    <div className="mx-auto w-full max-w-lg py-4">
      <div className="hax-card overflow-hidden">
        <div className="flex items-start gap-2.5 border-b border-warning/25 bg-warning/[0.07] px-4 py-3.5">
          <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg bg-warning/15 text-warning">
            <Lock className="size-4" />
          </span>
          <div className="min-w-0">
            <h1 className="font-display text-[16px] font-bold leading-tight">{copy.title}</h1>
            <p className="mt-1 text-[12.5px] leading-snug text-muted-foreground">{copy.body}</p>
          </div>
        </div>
        <RenewalPanel />
        {showBooksLink && (
          <div className="border-t px-4 py-2.5">
            <Link
              href="/home"
              className="text-[11.5px] font-semibold text-muted-foreground underline decoration-border underline-offset-4 hover:text-foreground"
            >
              {t("platform.openBooks")}
            </Link>
          </div>
        )}
      </div>
    </div>
  );
}

/** One-line strip for the top of the shell on a read-only shop. */
export function SubscriptionLockBanner() {
  const copy = useLockCopy();
  return (
    <div className="border-b border-warning/30 bg-warning/[0.08] px-3 py-2 sm:px-4 lg:px-6">
      <div className="mx-auto flex max-w-6xl items-center gap-2">
        <Lock className="size-3.5 shrink-0 text-warning" />
        <p className="min-w-0 flex-1 text-[11.5px] leading-snug">
          <span className="font-bold">{copy.title}</span>{" "}
          <span className="text-muted-foreground">{copy.body}</span>
        </p>
        <ReadOnlyBadge />
      </div>
    </div>
  );
}

export function RenewalPanel() {
  const { t } = useI18n();
  const fmt = useFormat();
  const { access, subscription, pending, renew } = usePlatform();
  const { business } = useSession();
  const [method, setMethod] = React.useState<BillingMethod>("mtn_momo");
  const [phone, setPhone] = React.useState(business?.phone ?? "");
  const [busy, setBusy] = React.useState(false);

  const waiting = pending[0] ?? null;
  const owes = access.subscription.balanceOwed > 0;
  const amount = owes ? access.subscription.balanceOwed : subscription?.amount_ugx ?? 0;
  const plan = access.subscription.plan ? PLAN_META[access.subscription.plan] : null;
  const phoneOk = isValidUgandanPhone(phone);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!phoneOk || busy) return;
    setBusy(true);
    try {
      await renew(method, phone);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3 p-4">
      <div className="grid grid-cols-2 gap-2">
        <div className="rounded-lg bg-muted/50 px-3 py-2">
          <div className="text-[9.5px] font-bold uppercase tracking-[0.12em] text-muted-foreground">
            {t("platform.balanceLabel")}
          </div>
          <div className={cn("mt-0.5 font-display text-[17px] font-bold tabular", owes && "text-warning")}>
            {ugx(amount)}
          </div>
        </div>
        <div className="rounded-lg bg-muted/50 px-3 py-2">
          <div className="text-[9.5px] font-bold uppercase tracking-[0.12em] text-muted-foreground">
            {t("platform.tierLabel")}
          </div>
          <div className="mt-0.5 truncate text-[13px] font-bold">
            {access.subscription.tier ? t(tierKey(access.subscription.tier)) : (plan ? t(plan.labelKey) : t("platform.tierFree"))}
          </div>
          <div className="text-[10px] text-muted-foreground">
            {access.subscription.periodEndsAt
              ? t("platform.periodEnds", { date: fmt.date(access.subscription.periodEndsAt) })
              : t("platform.periodNone")}
          </div>
        </div>
      </div>

      {access.subscription.smsCredits !== null && (
        <div className="flex items-center gap-2 rounded-lg border border-info/25 bg-info/[0.06] px-3 py-2 text-[11.5px]">
          <MessageSquare className="size-3.5 shrink-0 text-info" />
          <span>{t("platform.smsCredits", { count: access.subscription.smsCredits })}</span>
        </div>
      )}

      {waiting ? (
        <div className="rounded-lg border border-info/25 bg-info/[0.06] px-3 py-2.5">
          <div className="flex items-center gap-2 text-[12px] font-bold">
            <Clock className="size-3.5 text-info" />
            {t("platform.pendingConfirm")}
          </div>
          <p className="mt-1 text-[11px] leading-snug text-muted-foreground">
            {t("platform.pendingBody", { amount: ugx(waiting.amount_ugx).replace(/^UGX\s?/, "") })}
          </p>
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-2.5">
          <div>
            <Label className="text-[11px]">{t("platform.payWith")}</Label>
            <div className="mt-1 grid grid-cols-2 gap-2">
              {PROVIDERS.map((p) => {
                const active = method === p.method;
                return (
                  <button
                    key={p.method}
                    type="button"
                    onClick={() => setMethod(p.method)}
                    aria-pressed={active}
                    className={cn(
                      "flex h-10 items-center justify-center gap-1.5 rounded-lg border text-[12px] font-bold",
                      active
                        ? p.method === "mtn_momo"
                          ? "border-mtn/50 bg-mtn/15"
                          : "border-airtel/40 bg-airtel/10"
                        : "bg-card text-muted-foreground hover:bg-muted",
                    )}
                  >
                    <span
                      className={cn(
                        "size-2 rounded-full",
                        p.method === "mtn_momo" ? "bg-mtn" : "bg-airtel",
                      )}
                    />
                    {t(p.labelKey)}
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <Label htmlFor="renew-phone" className="text-[11px]">
              {t("platform.momoNumber")}
            </Label>
            <Input
              id="renew-phone"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="0772 345 678"
              inputMode="tel"
              className={cn("mt-1 h-10", phone.length > 0 && !phoneOk && "border-destructive/60")}
            />
          </div>

          <div className="flex items-start gap-2 rounded-lg bg-muted/50 px-3 py-2">
            <Info className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
            <p className="text-[10.5px] leading-snug text-muted-foreground">
              {t("platform.ussdPlaceholder", { code: PROVIDERS.find((p) => p.method === method)?.ussd ?? "" })}
            </p>
          </div>

          <Button type="submit" variant="brand" className="w-full" disabled={!phoneOk || busy}>
            <HandCoins />
            {t("platform.requestRenewal")}
          </Button>
        </form>
      )}

      <div className="flex items-start gap-2 rounded-lg border border-success/25 bg-success/[0.06] px-3 py-2">
        <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-success" />
        <p className="text-[10.5px] leading-snug">{t("platform.dataSafe")}</p>
      </div>

      {access.supportPhone ? (
        <Button variant="ghost" size="sm" className="w-full" asChild>
          <a href={`tel:${access.supportPhone.replace(/[^\d+]/g, "")}`}>
            <LifeBuoy />
            {t("platform.supportWith", { phone: access.supportPhone })}
          </a>
        </Button>
      ) : null}
    </div>
  );
}

function tierKey(tier: "free_starter" | "pro_shop" | "enterprise_branch") {
  if (tier === "free_starter") return "platform.tierFree" as const;
  if (tier === "pro_shop") return "platform.tierPro" as const;
  return "platform.tierEnterprise" as const;
}

/** Read-only stamp used by screens that stay visible while locked. */
export function ReadOnlyBadge() {
  const { t } = useI18n();
  return (
    <Badge variant="muted" size="sm" className="gap-1">
      <AlertTriangle className="size-2.5" />
      {t("platform.readOnlyBadge")}
    </Badge>
  );
}
