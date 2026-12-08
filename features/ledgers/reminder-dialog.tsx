"use client";

/**
 * One message, any language pack, three tones.
 *
 * The shopkeeper knows which tone will work on this customer; the app only has
 * to make the balance exact and the payment details correct. Both language
 * versions are generated from the same figures, so they can never disagree.
 */

import * as React from "react";
import { ClipboardCopy, MessageCircle, MessageSquareText, Send } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/lib/i18n/provider";
import { useSession } from "@/components/providers/session-provider";
import { prettyPhone, ugx } from "@/lib/format";
import { cn } from "@/lib/utils";
import {
  REMINDER_LANGUAGES,
  buildReminderMessage,
  smsHref,
  smsSegments,
  whatsappHref,
  type ReminderLang,
  type ReminderTone,
} from "@/lib/ledgers/reminder";
import { loadDictionary, type PartialDictionary } from "@/lib/i18n/dictionaries";
import { LANGUAGE_BY_CODE } from "@/locales/languages";
import { logReminderSent } from "@/lib/db/ledgers";
import type { Debtor } from "@/lib/ledgers/debtors";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

export function ReminderDialog({
  debtor,
  open,
  onOpenChange,
  momoPhone,
}: {
  debtor: Debtor | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The number the shop receives money on; printed in every reminder. */
  momoPhone: string;
}) {
  const { t, locale } = useI18n();
  const { business, branch, staff, role } = useSession();
  // The reminder opens in the language the shop is already using — the SMS and
  // the app should not disagree about which language this business speaks.
  const [lang, setLang] = React.useState<ReminderLang>(
    REMINDER_LANGUAGES.includes(locale) ? locale : "en",
  );
  const [pack, setPack] = React.useState<PartialDictionary>({});
  const [tone, setTone] = React.useState<ReminderTone>("polite");
  const [sent, setSent] = React.useState(false);

  // The SMS is generated from the selected pack, downloaded on demand.
  React.useEffect(() => {
    let cancelled = false;
    (async () => {
      const dict = await loadDictionary(lang);
      if (!cancelled) setPack(dict);
    })();
    return () => {
      cancelled = true;
    };
  }, [lang]);

  React.useEffect(() => {
    if (!open) return;
    setLang(REMINDER_LANGUAGES.includes(locale) ? locale : "en");
    setSent(false);
    setTone(debtor && debtor.days_overdue > 14 ? "firm" : "polite");
  }, [open, debtor]);

  const message = debtor
    ? buildReminderMessage({
        customerName: debtor.customer.name,
        businessName: business?.name ?? "Hax shop",
        branchName: branch?.name ?? null,
        balance: debtor.balance,
        daysOverdue: debtor.days_overdue,
        dueDate: debtor.oldest_due
          ? new Date(debtor.oldest_due).toLocaleDateString("en-GB", {
              day: "2-digit",
              month: "short",
              year: "numeric",
            })
          : null,
        momoPhone,
        momoName: staff?.full_name ?? business?.name ?? "Hax shop",
        ownerName: staff?.full_name ?? "Hax shop",
        lang,
        tone,
        pack,
      })
    : "";

  const record = React.useCallback(
    async (channel: "whatsapp" | "sms") => {
      if (!debtor || !business || !branch || !staff) return;
      await logReminderSent({
        ctx: { business_id: business.id, branch_id: branch.id, staff, role },
        customer: debtor.customer,
        channel,
        message,
        balance: debtor.balance,
      });
      setSent(true);
      toast.success(t("led.reminderSent", { name: debtor.customer.name }), {
        description: ugx(debtor.balance),
      });
    },
    [debtor, business, branch, staff, role, message, t],
  );

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(message);
      toast.success(t("led.copy"));
    } catch {
      toast.error(t("err.clipboard"));
    }
  };

  const phone = debtor?.customer.phone ?? "";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg p-0">
        <div className="border-b px-4 pb-3 pt-4">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <MessageSquareText className="size-4" />
              {t("led.reminderTitle")}
            </DialogTitle>
            <DialogDescription>{t("led.reminderDesc")}</DialogDescription>
          </DialogHeader>
          {debtor && (
            <div className="mt-2 flex items-center justify-between rounded-lg bg-muted/60 px-2.5 py-1.5">
              <div className="min-w-0">
                <p className="truncate text-[12.5px] font-bold">{debtor.customer.name}</p>
                <p className="text-[10px] text-muted-foreground">
                  {debtor.customer.phone ? prettyPhone(debtor.customer.phone) : t("led.noPhone")}
                </p>
              </div>
              <div className="text-right">
                <p className="text-[13px] font-bold tabular">{ugx(debtor.balance)}</p>
                <p className="text-[10px] text-muted-foreground">
                  {debtor.days_overdue > 0
                    ? t("led.daysLate", { days: debtor.days_overdue })
                    : t("led.dueToday")}
                </p>
              </div>
            </div>
          )}
        </div>

        <div className="space-y-3 px-4 py-3">
          <div className="grid grid-cols-2 gap-2">
            <div>
              <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                {t("led.language")}
              </span>
              <div className="flex gap-1">
                {REMINDER_LANGUAGES.map((code) => (
                  <button
                    key={code}
                    type="button"
                    onClick={() => setLang(code)}
                    aria-pressed={lang === code}
                    className={cn(
                      "h-9 flex-1 rounded-lg border text-[11.5px] font-semibold",
                      lang === code ? "border-foreground bg-foreground text-background" : "bg-card",
                    )}
                  >
                    {LANGUAGE_BY_CODE[code]?.native ?? code}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                {t("led.tone")}
              </span>
              <div className="flex gap-1">
                {(
                  [
                    ["polite", t("led.tonePolite")],
                    ["firm", t("led.toneFirm")],
                  ] as [ReminderTone, string][]
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    onClick={() => setTone(value)}
                    aria-pressed={tone === value}
                    className={cn(
                      "h-9 flex-1 rounded-lg border text-[11.5px] font-semibold",
                      tone === value ? "border-foreground bg-foreground text-background" : "bg-card",
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between">
              <span className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                {t("led.message")}
              </span>
              <Badge variant={smsSegments(message) > 2 ? "warning" : "muted"} size="sm">
                {t("led.smsParts", { count: smsSegments(message) })}
              </Badge>
            </div>
            <pre className="max-h-52 whitespace-pre-wrap rounded-lg border bg-muted/40 p-3 font-sans text-[12px] leading-relaxed">
{message}
            </pre>
          </div>
        </div>

        <div className="border-t px-4 py-3">
          <div className="flex gap-1.5">
            <a
              href={phone ? whatsappHref(phone, message) : "#"}
              target="_blank"
              rel="noreferrer"
              onClick={(e) => {
                if (!phone) {
                  e.preventDefault();
                  toast.error(t("led.noPhone"));
                  return;
                }
                void record("whatsapp");
              }}
              className={cn(
                "inline-flex h-11 flex-1 items-center justify-center gap-1.5 rounded-lg bg-success text-[12.5px] font-semibold text-white",
                !phone && "pointer-events-none opacity-50",
              )}
            >
              <MessageCircle className="size-4" />
              {t("led.sendWhatsapp")}
            </a>
            <a
              href={phone ? smsHref(phone, message) : "#"}
              onClick={(e) => {
                if (!phone) {
                  e.preventDefault();
                  toast.error(t("led.noPhone"));
                  return;
                }
                void record("sms");
              }}
              className={cn(
                "inline-flex h-11 items-center justify-center gap-1.5 rounded-lg border-2 border-input bg-card px-3 text-[12.5px] font-semibold",
                !phone && "pointer-events-none opacity-50",
              )}
            >
              <Send className="size-4" />
              {t("led.sendSms")}
            </a>
            <Button variant="ghost" size="icon" onClick={copy} aria-label={t("led.copy")}>
              <ClipboardCopy className="size-4" />
            </Button>
          </div>
          <p className="mt-2 text-center text-[10px] text-muted-foreground">
            {sent ? t("led.reminderSent", { name: debtor?.customer.name ?? "" }) : t("led.reminderDesc")}
          </p>
        </div>
      </DialogContent>
    </Dialog>
  );
}
