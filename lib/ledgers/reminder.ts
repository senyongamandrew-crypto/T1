/**
 * Reminder messages that a Ugandan customer will actually read.
 *
 * Rules the shop asked for: say the exact balance, say the exact phone to pay
 * into, keep it short enough to arrive as one SMS, and never insult the person
 * — the kukopa relationship is worth more than the 20,000 shillings.
 *
 * The wording lives in the language packs (`reminder.*`), not in this file, so
 * a Lusoga shop sends Lusoga. A pack that has not translated a line falls back
 * to English rather than sending a sentence with a hole in it.
 */
import { translate } from "@/lib/i18n";
import type { TranslationKey } from "@/lib/i18n";
import type { PartialDictionary } from "@/lib/i18n/dictionaries";
import type { LocaleCode } from "@/locales/languages";

export type ReminderLang = LocaleCode;
/** Packs whose reminder copy is written and reviewed enough to send. */
export const REMINDER_LANGUAGES: LocaleCode[] = ["en", "lg", "sw"];

export type ReminderTone = "polite" | "firm" | "thanks";

export type ReminderInput = {
  customerName: string;
  businessName: string;
  branchName?: string | null;
  balance: number;
  daysOverdue: number;
  dueDate?: string | null;
  /** The number the shop receives customer money on. */
  momoPhone: string;
  momoName: string;
  ownerName: string;
  lang?: ReminderLang;
  tone?: ReminderTone;
};

const money = (n: number) => n.toLocaleString("en-UG");

function firstName(full: string): string {
  const parts = full.trim().split(/\s+/);
  return parts.length > 1 ? parts[0] : full;
}

export function buildReminderMessage(input: ReminderInput & { pack?: PartialDictionary }): string {
  const pack = input.pack ?? {};
  const t = (key: TranslationKey, vars?: Record<string, string | number>) => translate(key, vars, pack);
  const tone = input.tone ?? (input.daysOverdue > 14 ? "firm" : "polite");
  const name = firstName(input.customerName);
  const amount = `UGX ${money(input.balance)}`;

  const signature = t("reminder.signature", { business: input.ownerName });

  if (tone === "thanks") {
    return [t("reminder.thanks", { name }), signature].join("\n");
  }

  const lines = [
    input.branchName
      ? t("reminder.greetingBranch", { name, business: input.businessName, branch: input.branchName })
      : t("reminder.greeting", { name, business: input.businessName }),
    t("reminder.balance", { amount }),
    input.daysOverdue > 0
      ? t("reminder.overdue", { days: input.daysOverdue })
      : t("reminder.dueSoon"),
    t("reminder.pay", { name: input.momoName, phone: input.momoPhone }),
    tone === "firm" ? t("reminder.firmNote") : t("reminder.politeNote"),
    signature,
  ];

  return lines.join("\n");
}

/** SMS is billed per 160-character segment; show the merchant what it costs. */
export function smsSegments(message: string): number {
  return Math.max(1, Math.ceil(message.length / 160));
}

export function isSingleSms(message: string): boolean {
  return smsSegments(message) === 1;
}

/** Dialer link — every feature phone in Kampala supports smsto:. */
export function smsHref(phone: string, message: string): string {
  const digits = phone.replace(/\D/g, "");
  const withCountry = digits.startsWith("256") ? digits : digits.replace(/^0/, "256");
  return `sms:+${withCountry}?body=${encodeURIComponent(message)}`;
}

export function whatsappHref(phone: string, message: string): string {
  const digits = phone.replace(/\D/g, "");
  const withCountry = digits.startsWith("256") ? digits : digits.replace(/^0/, "256");
  return `https://wa.me/${withCountry}?text=${encodeURIComponent(message)}`;
}
