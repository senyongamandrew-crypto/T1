/**
 * The arithmetic of an SMS blast, and the copy that goes in it.
 *
 * Three numbers decide whether a campaign may leave, and all three are computed
 * here so the builder, the send and the audit row agree:
 *
 *   · **who** — opted in, not opted out, and inside the chosen segment;
 *   · **how long** — GSM-7 fits 160 characters, or 153 per part once the message
 *     is split; a single emoji or a Luganda ŋ drags it to UCS-2 and 70/67. This
 *     is why the preview shows segments, not characters;
 *   · **what it costs** — segments × recipients, against a wallet, with nothing
 *     sent when it does not fit.
 *
 * Opt-out is not a setting: `STOP` is an unsubscribe, and the sender appends the
 * instruction so the option exists on every handset that needs it.
 */

import type { Customer, SmsAudience } from "@/types/domain";

/* --------------------------------------------------------------- segments */

/** GSM 03.38 basic alphabet, extended to the characters we actually type. */
const GSM7 =
  "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?" +
  "¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà";

export function isGsm7(text: string): boolean {
  for (const char of text) if (!GSM7.includes(char)) return false;
  return true;
}

/** Parts the network will bill for one body. Empty is one part, not zero. */
export function segmentsOf(body: string): number {
  const text = String(body ?? "");
  const single = isGsm7(text) ? 160 : 70;
  const part = isGsm7(text) ? 153 : 67;
  if (text.length === 0) return 1;
  if (text.length <= single) return 1;
  return Math.ceil(text.length / part);
}

/** What one campaign costs, in credits (one credit = one segment). */
export function campaignCost(recipients: number, body: string): { segments: number; credits: number } {
  const segments = segmentsOf(body);
  return { segments, credits: Math.max(0, Math.round(recipients)) * segments };
}

/* --------------------------------------------------------------- audiences */

export const AUDIENCE_META: Record<SmsAudience, { labelKey: string; hintKey: string }> = {
  all_opted_in: { labelKey: "mkt.aud.all", hintKey: "mkt.aud.allHint" },
  first_time: { labelKey: "mkt.aud.first", hintKey: "mkt.aud.firstHint" },
  regulars: { labelKey: "mkt.aud.regulars", hintKey: "mkt.aud.regularsHint" },
  inactive_14: { labelKey: "mkt.aud.in14", hintKey: "mkt.aud.in14Hint" },
  inactive_30: { labelKey: "mkt.aud.in30", hintKey: "mkt.aud.in30Hint" },
  birthday_today: { labelKey: "mkt.aud.bdayToday", hintKey: "mkt.aud.bdayTodayHint" },
  birthday_week: { labelKey: "mkt.aud.bdayWeek", hintKey: "mkt.aud.bdayWeekHint" },
};

/** May this customer be messaged at all? */
export function optedIn(customer: Pick<Customer, "sms_opt_in" | "opt_out_at">): boolean {
  return customer.sms_opt_in === true && !customer.opt_out_at;
}

const DAY = 86_400_000;

/** Does one customer belong in the chosen audience today? */
export function matchesAudience(
  customer: Pick<Customer, "sms_opt_in" | "opt_out_at" | "visit_count" | "last_activity_at" | "dob_month_day">,
  audience: SmsAudience,
  now: Date = new Date(),
): boolean {
  // Opt-out outranks every segment, including "birthday today".
  if (!optedIn(customer)) return false;
  const visits = customer.visit_count ?? 0;
  const today = `${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const last = customer.last_activity_at ? new Date(customer.last_activity_at).getTime() : null;
  const idleDays = last === null ? null : Math.floor((now.getTime() - last) / DAY);

  switch (audience) {
    case "all_opted_in":
      return true;
    case "first_time":
      return visits <= 1;
    case "regulars":
      return visits >= 3;
    case "inactive_14":
      return idleDays !== null && idleDays >= 14;
    case "inactive_30":
      return idleDays !== null && idleDays >= 30;
    case "birthday_today":
      return customer.dob_month_day === today;
    case "birthday_week": {
      const dob = customer.dob_month_day;
      if (!dob) return false;
      // Within the next seven days, wrapping the new year.
      for (let offset = 0; offset < 7; offset += 1) {
        const probe = new Date(now.getTime() + offset * DAY);
        const key = `${String(probe.getMonth() + 1).padStart(2, "0")}-${String(probe.getDate()).padStart(2, "0")}`;
        if (dob === key) return true;
      }
      return false;
    }
    default:
      return false;
  }
}

export function audienceMembers<T extends Parameters<typeof matchesAudience>[0]>(
  customers: T[],
  audience: SmsAudience,
  now: Date = new Date(),
): T[] {
  return customers.filter((customer) => matchesAudience(customer, audience, now));
}

/* ------------------------------------------------------------------ copy */

export const STOP_INSTRUCTION = "Reply STOP to opt out.";
export const STOP_KEYWORDS = ["stop", "stopall", "unsubscribe", "cancel", "end", "quit", "optout"];

/** Is this inbound message an unsubscribe? */
export function isStopKeyword(body: string): boolean {
  const word = String(body ?? "").trim().toLowerCase().replace(/[.!]+$/, "");
  return STOP_KEYWORDS.includes(word);
}

/** Append the opt-out line once — a message with two is a message nobody reads. */
export function withStopInstruction(body: string): string {
  const text = String(body ?? "").trim();
  if (/reply stop/i.test(text)) return text;
  return `${text} ${STOP_INSTRUCTION}`;
}

export type TemplateVars = {
  name: string;
  business: string;
  offer: string;
  /** `12 Jan`, already formatted by the caller's locale. */
  date?: string;
};

/** Fill `[Name]`-style placeholders case-insensitively, and trim spare spaces. */
export function renderTemplate(body: string, vars: TemplateVars): string {
  const map: Record<string, string> = {
    name: vars.name.split(/\s+/)[0] || vars.name,
    business: vars.business,
    offer: vars.offer,
    date: vars.date ?? "",
  };
  return String(body ?? "")
    .replace(/\[(name|business|offer|date)\]/gi, (_, key: string) => map[key.toLowerCase()] ?? "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

export type CampaignTemplate = { key: string; nameKey: string; body: string };

/**
 * The four starters. `[Offer]` stays visible in the body so an owner editing the
 * template sees what will be replaced, and the offer comes from the shop's own
 * reward label unless they type another.
 */
export const CAMPAIGN_TEMPLATES: CampaignTemplate[] = [
  {
    key: "slow_hour",
    nameKey: "mkt.tpl.slowName",
    body: "Quiet today? From 4 PM to 7 PM, enjoy [Offer] at [Business]. Come through — we saved you a seat.",
  },
  {
    key: "birthday",
    nameKey: "mkt.tpl.birthdayName",
    body: "Happy birthday, [Name]! Celebrate with us this week: [Offer] at [Business].",
  },
  {
    key: "weekly",
    nameKey: "mkt.tpl.weeklyName",
    body: "[Name], this week at [Business]: [Offer]. Valid until [Date].",
  },
  {
    key: "holiday",
    nameKey: "mkt.tpl.holidayName",
    body: "A little something from [Business]: [Offer] this holiday. Show this message at the counter.",
  },
];

/* ------------------------------------------------------------- the clock */

/**
 * Would sending now break the shop's quiet hours?
 *
 * The window wraps midnight (21 → 7), so "inside" is `hour >= start || hour <
 * end`. A zero-width window (start === end) means the owner turned the guardrail
 * off, which is their call.
 */
export function inQuietHours(at: Date, quiet: { start: number; end: number }): boolean {
  const hour = at.getHours();
  const { start, end } = quiet;
  if (start === end) return false;
  return start < end ? hour >= start && hour < end : hour >= start || hour < end;
}

/** The next hour at which the guardrail lifts, for the "send later" suggestion. */
export function nextAllowedSend(at: Date, quiet: { start: number; end: number }): Date {
  if (!inQuietHours(at, quiet)) return at;
  const next = new Date(at);
  next.setMinutes(0, 0, 0);
  while (inQuietHours(next, quiet)) next.setHours(next.getHours() + 1);
  return next;
}
