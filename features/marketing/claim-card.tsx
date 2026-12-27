"use client";

/**
 * The welcome card — the one form between a scan and a menu.
 *
 * Two doors and no wall: *Claim reward & view menu* for the customer who wants the
 * offer, *Skip & just view menu* for the one who does not. Name and mobile are the
 * only required fields, because a form that asks for four things before showing a
 * price list is a form nobody finishes; email and the birthday are optional and
 * each says what it unlocks.
 *
 * The consent checkbox starts empty and stays empty until it is ticked. Ticking it
 * is the only way a phone number enters an audience — the SMS is a favour, not a
 * condition of seeing the menu.
 */

import * as React from "react";
import { Check, Gift, Loader2, TriangleAlert } from "lucide-react";
import { useI18n } from "@/lib/i18n/provider";
import { claimWelcomeReward, type PublicCtx } from "@/lib/db/marketing";
import { dobMonthDayOf, normaliseLead, type LeadProblem } from "@/lib/marketing/lead";
import { formatRewardCode } from "@/lib/marketing/rewards";
import { useFormat } from "@/lib/i18n/format";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";

const MONTHS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
const DAYS = Array.from({ length: 31 }, (_, index) => index + 1);

type ProblemKey =
  | "pub.claim.errName"
  | "pub.claim.errPhone"
  | "pub.claim.errEmail"
  | "pub.claim.errDob"
  | "pub.claim.errDuplicate"
  | "pub.claim.errGeneric";

const PROBLEM_KEY: Record<LeadProblem | "duplicate" | "missing" | "plan" | "off" | "permission", ProblemKey> = {
  name: "pub.claim.errName",
  phone: "pub.claim.errPhone",
  email: "pub.claim.errEmail",
  dob: "pub.claim.errDob",
  duplicate: "pub.claim.errDuplicate",
  missing: "pub.claim.errGeneric",
  plan: "pub.claim.errGeneric",
  off: "pub.claim.errGeneric",
  permission: "pub.claim.errGeneric",
};

export type ClaimedReward = { code: string; expires_at: string; label: string; name: string };

export function ClaimCard({
  ctx,
  businessName,
  rewardLabel,
  expiryDays,
  stationName,
  onClaimed,
  onSkip,
}: {
  ctx: PublicCtx;
  businessName: string;
  rewardLabel: string;
  expiryDays: number;
  stationName: string | null;
  onClaimed: (reward: ClaimedReward) => void;
  onSkip: () => void;
}) {
  const { t, intlLocale } = useI18n();
  const [name, setName] = React.useState("");
  const [phone, setPhone] = React.useState("");
  const [email, setEmail] = React.useState("");
  const [day, setDay] = React.useState<number | "">("");
  const [month, setMonth] = React.useState<number | "">("");
  const [optIn, setOptIn] = React.useState(false);
  const [problem, setProblem] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  // Month names follow the app's language, not the build's — a Luganda screen
  // that lists "January" is a half-translated screen.
  const monthName = (value: number) =>
    new Intl.DateTimeFormat(intlLocale, { month: "long" }).format(new Date(2000, value - 1, 1));

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setProblem(null);
    const draft = {
      fullName: name,
      phone,
      email,
      dobDay: day === "" ? null : Number(day),
      dobMonth: month === "" ? null : Number(month),
      optIn,
    };
    // Say what is wrong before a single row is written.
    const check = normaliseLead(draft);
    if (!check.ok) {
      setProblem(PROBLEM_KEY[check.problem]);
      return;
    }
    setBusy(true);
    try {
      const result = await claimWelcomeReward(ctx, { draft, stationCode: null });
      if (result.ok) {
        onClaimed({
          code: result.reward.code,
          expires_at: result.reward.expires_at,
          label: result.reward.reward_label,
          name: result.customer.name,
        });
        return;
      }
      setProblem(PROBLEM_KEY[result.problem]);
    } catch {
      setProblem("pub.claim.errGeneric");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto w-full max-w-md px-4 py-6">
      <div className="hax-card overflow-hidden">
        <div className="bg-brand px-5 pb-5 pt-6 text-brand-foreground">
          <span className="flex size-11 items-center justify-center rounded-xl bg-white/15">
            <Gift className="size-5" aria-hidden />
          </span>
          <h1 className="mt-3 font-display text-xl font-bold leading-tight">
            {t("pub.claim.title", { business: businessName })}
          </h1>
          <p className="mt-1 text-[13px] leading-snug text-white/90">
            {t("pub.claim.body", { reward: rewardLabel })}
          </p>
          {stationName && (
            <p className="mt-2 inline-flex items-center gap-1 rounded-md bg-white/15 px-2 py-1 text-[11px] font-semibold">
              {t("pub.claim.station", { station: stationName })}
            </p>
          )}
        </div>

        <form onSubmit={submit} className="space-y-3 p-4">
          <div>
            <Label htmlFor="lead-name">{t("pub.claim.name")}</Label>
            <Input
              id="lead-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              autoComplete="name"
              placeholder={t("pub.claim.namePh")}
              maxLength={60}
              required
            />
          </div>
          <div>
            <Label htmlFor="lead-phone">{t("pub.claim.phone")}</Label>
            <Input
              id="lead-phone"
              value={phone}
              onChange={(event) => setPhone(event.target.value)}
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              placeholder="07XX XXX XXX"
              required
            />
            <p className="mt-1 text-[10.5px] text-muted-foreground">{t("pub.claim.phoneHint")}</p>
          </div>
          <div>
            <Label htmlFor="lead-email">{t("pub.claim.email")}</Label>
            <Input
              id="lead-email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              type="email"
              autoComplete="email"
              placeholder={t("pub.claim.optional")}
              maxLength={80}
            />
          </div>
          <div>
            <Label>{t("pub.claim.birthday")}</Label>
            <div className="flex items-center gap-1.5">
              <select
                value={day}
                onChange={(event) => setDay(event.target.value === "" ? "" : Number(event.target.value))}
                className="h-9 flex-1 rounded-lg border bg-background px-2 text-[13px]"
                aria-label={t("pub.claim.day")}
              >
                <option value="">{t("pub.claim.day")}</option>
                {DAYS.map((value) => (
                  <option key={value} value={value}>{value}</option>
                ))}
              </select>
              <select
                value={month}
                onChange={(event) => setMonth(event.target.value === "" ? "" : Number(event.target.value))}
                className="h-9 flex-[1.4] rounded-lg border bg-background px-2 text-[13px]"
                aria-label={t("pub.claim.month")}
              >
                <option value="">{t("pub.claim.month")}</option>
                {MONTHS.map((value) => (
                  <option key={value} value={value}>
                    {monthName(value)}
                  </option>
                ))}
              </select>
            </div>
            <p className="mt-1 text-[10.5px] text-muted-foreground">
              {t("pub.claim.birthdayHint")}
              {day !== "" && month !== "" && dobMonthDayOf(Number(month), Number(day)) === null
                ? ` · ${t("pub.claim.errDob")}`
                : ""}
            </p>
          </div>

          <label className="flex items-start gap-2 rounded-lg border bg-muted/30 p-2.5">
            <input
              type="checkbox"
              checked={optIn}
              onChange={(event) => setOptIn(event.target.checked)}
              className="mt-0.5 size-4 shrink-0 accent-[hsl(var(--brand))]"
            />
            <span className="text-[11.5px] leading-snug">
              {t("pub.claim.optIn", { business: businessName })}
            </span>
          </label>

          {problem && (
            <p className="flex items-start gap-1.5 rounded-lg border border-destructive/40 bg-destructive/6 p-2 text-[11.5px] leading-snug">
              <TriangleAlert className="mt-px size-3.5 shrink-0" aria-hidden />
              {t(problem as ProblemKey)}
            </p>
          )}

          <Button type="submit" className="w-full" size="lg" disabled={busy}>
            {busy ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />}
            {t("pub.claim.submit")}
          </Button>
          <button
            type="button"
            onClick={onSkip}
            className="w-full text-center text-[12px] font-semibold text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
          >
            {t("pub.claim.skip")}
          </button>
          <p className="text-center text-[10px] leading-snug text-muted-foreground">
            {t("pub.claim.finePrint", { days: expiryDays })}
          </p>
        </form>
      </div>
    </div>
  );
}

/** The code, big enough to read across a counter. */
export function ClaimedCard({
  reward,
  businessName,
  onViewMenu,
}: {
  reward: ClaimedReward;
  businessName: string;
  onViewMenu: () => void;
}) {
  const { t } = useI18n();
  const { date } = useFormat();
  return (
    <div className="mx-auto w-full max-w-md px-4 py-6">
      <div className="hax-card overflow-hidden text-center">
        <div className="bg-brand px-5 pb-6 pt-7 text-brand-foreground">
          <span className="mx-auto flex size-12 items-center justify-center rounded-full bg-white/15">
            <Gift className="size-6" aria-hidden />
          </span>
          <h1 className="mt-3 font-display text-lg font-bold">{t("pub.claim.thanks", { name: reward.name })}</h1>
          <p className="mt-1 text-[12.5px] leading-snug text-white/90">{t("pub.claim.thanksBody", { business: businessName })}</p>
        </div>
        <div className="p-5">
          <div className="text-[10px] font-bold uppercase tracking-[0.14em] text-muted-foreground">
            {t("pub.claim.yourCode")}
          </div>
          <div className="mt-1 font-display text-[34px] font-bold tracking-[0.12em] tabular-nums">
            {formatRewardCode(reward.code)}
          </div>
          <p className="mt-1 text-[12px] text-muted-foreground">{reward.label}</p>
          <p className={cn("mt-3 rounded-lg border bg-muted/30 p-2 text-[11.5px] leading-snug")}>
            {t("pub.claim.expires", { date: date(reward.expires_at) })}
          </p>
          <Button className="mt-3 w-full" onClick={onViewMenu}>
            {t("pub.claim.viewMenu")}
          </Button>
        </div>
      </div>
    </div>
  );
}
