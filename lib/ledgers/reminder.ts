/**
 * Reminder messages that a Ugandan customer will actually read.
 *
 * Rules the shop asked for: say the exact balance, say the exact phone to pay
 * into, keep it short enough to arrive as one SMS, and never insult the person
 * — the kukopa relationship is worth more than the 20,000 shillings.
 */

export type ReminderLang = "en" | "lg";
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

function dueLineEn(input: ReminderInput): string {
  if (input.daysOverdue > 0) {
    return `That is ${input.daysOverdue} day${input.daysOverdue === 1 ? "" : "s"} past ${input.dueDate ? `the ${input.dueDate} due date` : "the agreed date"}.`;
  }
  return "It is due this week.";
}

function dueLineLg(input: ReminderInput): string {
  if (input.daysOverdue > 0) {
    return `Ennaku ${input.daysOverdue} eziyise okuva lwe gwali gukoma${input.dueDate ? ` (${input.dueDate})` : ""}.`;
  }
  return "Gukoma mu wiiki eno.";
}

export function buildReminderMessage(input: ReminderInput): string {
  const lang = input.lang ?? "en";
  const tone = input.tone ?? (input.daysOverdue > 14 ? "firm" : "polite");
  const name = firstName(input.customerName);

  if (tone === "thanks") {
    return lang === "lg"
      ? `Webale nnyo ${name} kubanga wasasula amabanja go. Kino kye kiseera ky'okukukkiriza okukongoza ebintu ebirala ku kukopa. — ${input.businessName}`
      : `Thank you ${name} for clearing your kukopa balance. You are welcome to buy on credit again whenever you need. — ${input.businessName}`;
  }

  if (lang === "lg") {
    const lines = [
      `Ki kati ${name}, kino kye ${input.businessName}${input.branchName ? `, ${input.branchName}` : ""}.`,
      `Amabanja go ga kukopa ge UGX ${money(input.balance)}. ${dueLineLg(input)}`,
      `Osasula ku ${input.momoName} ${input.momoPhone} oba jjangu mu dduuka.`,
    ];
    if (tone === "firm") {
      lines.push("Tukusaba okusasula mu nnaku ssatu ezijja tusobole okuddamu okukuwola.");
    } else {
      lines.push("Webale nnyo.");
    }
    lines.push(`— ${input.ownerName}`);
    return lines.join("\n");
  }

  const lines = [
    `Hello ${name}, this is ${input.businessName}${input.branchName ? ` at ${input.branchName}` : ""}.`,
    `Your kukopa balance is UGX ${money(input.balance)}. ${dueLineEn(input)}`,
    `You can pay by MTN MoMo or Airtel Money to ${input.momoName}, ${input.momoPhone}.`,
  ];
  if (tone === "firm") {
    lines.push("Please clear it within 3 days so we can keep serving you on credit.");
  } else {
    lines.push("Thank you — no rush if you let us know when you are coming.");
  }
  lines.push(`— ${input.ownerName}`);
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
