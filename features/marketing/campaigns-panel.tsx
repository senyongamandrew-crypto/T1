"use client";

/**
 * The campaign builder.
 *
 * Written the way a shopkeeper thinks, not the way a mail-merge thinks: pick who
 * (a plain sentence about people), pick a starter, change the words, watch the
 * three numbers that matter — how many people, how many parts per message, how many
 * credits — then send now or leave it for the morning.
 *
 * The preview is not decoration. It is the same `segmentsOf` / `campaignCost` /
 * `audienceMembers` the send runs, so the figure on the screen is the figure the
 * wallet is charged. When it does not fit, the button is disabled and the panel
 * says by how much, with the top-up beside it rather than after the failure.
 *
 * Opt-out is structural: the audience is computed from `sms_opt_in && !opt_out_at`,
 * and the STOP line is appended at send time whether or not the owner typed it.
 */

import * as React from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { CalendarClock, Megaphone, Send, Sparkles, Wallet } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/lib/i18n/provider";
import { getDb } from "@/lib/db";
import {
  previewCampaign,
  saveCampaign,
  sendCampaign,
  topUpCredits,
  type MarketingCtx,
} from "@/lib/db/marketing";
import { AUDIENCE_META, CAMPAIGN_TEMPLATES, STOP_INSTRUCTION } from "@/lib/marketing/sms";
import { SMS_AUDIENCES, type SmsAudience, type SmsCampaign } from "@/types/domain";
import { useFormat } from "@/lib/i18n/format";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { NumericInput } from "@/components/ui/numeric-input";
import { Section } from "@/components/shared/section";
import { EmptyState } from "@/components/shared/bits";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

const STATUS_VARIANT: Record<SmsCampaign["status"], "muted" | "info" | "success" | "warning" | "danger"> = {
  DRAFT: "muted",
  SCHEDULED: "warning",
  SENT: "success",
  BLOCKED: "danger",
};

export function CampaignsPanel({ ctx, balance }: { ctx: MarketingCtx; balance: number }) {
  const { t } = useI18n();
  const { dateTime } = useFormat();

  const [name, setName] = React.useState("");
  const [body, setBody] = React.useState(CAMPAIGN_TEMPLATES[0].body);
  const [template, setTemplate] = React.useState(CAMPAIGN_TEMPLATES[0].key);
  const [audience, setAudience] = React.useState<SmsAudience>("all_opted_in");
  const [when, setWhen] = React.useState<"" | "now" | "schedule">("");
  const [scheduleAt, setScheduleAt] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [topUpOpen, setTopUpOpen] = React.useState(false);

  const preview = useLiveQuery(
    async () => previewCampaign({ business_id: ctx.business_id, audience, body }),
    [ctx.business_id, audience, body],
  );

  const history = useLiveQuery(
    async () =>
      (await getDb().sms_campaigns.where("business_id").equals(ctx.business_id).toArray()).sort((a, b) =>
        b.updated_at.localeCompare(a.updated_at),
      ),
    [ctx.business_id],
  );

  const segments = preview?.segments ?? 1;
  const credits = preview?.credits ?? 0;
  const recipients = preview?.recipients ?? 0;
  const affordable = credits <= balance;

  function useTemplate(key: string) {
    const found = CAMPAIGN_TEMPLATES.find((row) => row.key === key);
    if (!found) return;
    setTemplate(found.key);
    setBody(found.body);
    if (!name.trim()) setName(t(found.nameKey as "mkt.tpl.slowName"));
  }

  async function submitNow() {
    setBusy(true);
    try {
      const saved = await saveCampaign(ctx, { name: name.trim() || t("mkt.cmp.untitled"), body, audience, template });
      const result = await sendCampaign(ctx, saved.id);
      if (result.status === "SENT") {
        toast.success(t("mkt.cmp.sent", { n: result.recipients }));
        setName("");
      } else {
        toast.error(t("mkt.cmp.blockedToast", { reason: result.blocked_reason ?? "" }));
      }
    } catch {
      toast.error(t("mkt.err.generic"));
    } finally {
      setBusy(false);
    }
  }

  async function submitSchedule() {
    if (!scheduleAt) {
      toast.error(t("mkt.cmp.scheduleHint"));
      return;
    }
    setBusy(true);
    try {
      const saved = await saveCampaign(ctx, {
        name: name.trim() || t("mkt.cmp.untitled"),
        body,
        audience,
        template,
        scheduled_at: new Date(scheduleAt).toISOString(),
      });
      toast.success(t("mkt.cmp.scheduled", { date: dateTime(saved.scheduled_at ?? scheduleAt) }));
      setName("");
    } catch {
      toast.error(t("mkt.err.generic"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3">
      <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_340px]">
        <Section title={t("mkt.cmp.title")} action={t("mkt.cmp.step", { n: 1 })} padded={false}>
          <div className="space-y-3 p-3">
            <div>
              <Label htmlFor="cmp-templates">{t("mkt.cmp.templates")}</Label>
              <div id="cmp-templates" className="mt-1 flex flex-wrap gap-1.5">
                {CAMPAIGN_TEMPLATES.map((row) => (
                  <Button
                    key={row.key}
                    size="sm"
                    variant={template === row.key ? "default" : "outline"}
                    onClick={() => useTemplate(row.key)}
                  >
                    <Sparkles className="size-3.5" />
                    {t(row.nameKey as "mkt.tpl.slowName")}
                  </Button>
                ))}
              </div>
            </div>

            <div className="grid gap-2 sm:grid-cols-2">
              <div>
                <Label htmlFor="cmp-name">{t("mkt.cmp.name")}</Label>
                <Input
                  id="cmp-name"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder={t("mkt.cmp.namePh")}
                  maxLength={60}
                />
              </div>
              <div>
                <Label htmlFor="cmp-audience">{t("mkt.cmp.audience")}</Label>
                <select
                  id="cmp-audience"
                  value={audience}
                  onChange={(event) => setAudience(event.target.value as SmsAudience)}
                  className="h-9 w-full rounded-lg border bg-background px-2 text-[13px]"
                >
                  {SMS_AUDIENCES.map((row) => (
                    <option key={row} value={row}>
                      {t(AUDIENCE_META[row].labelKey as "mkt.aud.all")}
                    </option>
                  ))}
                </select>
                <p className="mt-1 text-[10.5px] leading-snug text-muted-foreground">
                  {t(AUDIENCE_META[audience].hintKey as "mkt.aud.allHint")}
                </p>
              </div>
            </div>

            <div>
              <Label htmlFor="cmp-body">{t("mkt.cmp.body")}</Label>
              <textarea
                id="cmp-body"
                value={body}
                onChange={(event) => setBody(event.target.value.slice(0, 480))}
                rows={4}
                maxLength={480}
                className="mt-1 w-full resize-y rounded-lg border bg-background p-2.5 text-[13px] leading-relaxed"
                placeholder={t("mkt.cmp.bodyPh")}
              />
              <p className="mt-1 text-[10.5px] leading-snug text-muted-foreground">
                {t("mkt.cmp.bodyHint", { stop: STOP_INSTRUCTION })}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <Button size="sm" variant={when === "now" ? "default" : "outline"} onClick={() => setWhen("now")}>
                <Send className="size-3.5" />
                {t("mkt.cmp.sendNow")}
              </Button>
              <Button
                size="sm"
                variant={when === "schedule" ? "default" : "outline"}
                onClick={() => setWhen("schedule")}
              >
                <CalendarClock className="size-3.5" />
                {t("mkt.cmp.schedule")}
              </Button>
              {when === "schedule" && (
                <input
                  type="datetime-local"
                  value={scheduleAt}
                  onChange={(event) => setScheduleAt(event.target.value)}
                  className="h-8 rounded-lg border bg-background px-2 text-[12px]"
                  aria-label={t("mkt.cmp.schedule")}
                />
              )}
            </div>
          </div>
        </Section>

        <div className="space-y-3">
          <Section title={t("mkt.cmp.preview")} padded={false}>
            <div className="space-y-2 p-3">
              <div className="rounded-lg border bg-muted/30 p-2.5">
                <div className="text-[10px] font-bold uppercase tracking-[0.1em] text-muted-foreground">
                  {t("mkt.cmp.previewHint")}
                </div>
                <p className="mt-1 whitespace-pre-wrap break-words text-[12px] leading-relaxed">
                  {body.replace(/\[Name\]/gi, "Amina").replace(/\[Business\]/gi, "your shop").replace(/\[Offer\]/gi, "a free soda")}
                </p>
                <p className="mt-1 text-[10.5px] text-muted-foreground">{STOP_INSTRUCTION}</p>
              </div>

              <dl className="grid grid-cols-2 gap-2">
                <Metric label={t("mkt.cmp.recipientsLabel")} value={String(recipients)} />
                <Metric label={t("mkt.cmp.segmentsLabel")} value={String(segments)} />
                <Metric label={t("mkt.cmp.creditsLabel")} value={String(credits)} />
                <Metric label={t("mkt.cmp.balanceLabel")} value={String(balance)} />
              </dl>

              {!affordable && (
                <div className="rounded-lg border border-destructive/40 bg-destructive/6 p-2.5">
                  <p className="text-[11.5px] leading-snug">
                    {t("mkt.cmp.shortBy", { n: credits - balance })}
                  </p>
                  <Button size="sm" className="mt-2 w-full" onClick={() => setTopUpOpen(true)}>
                    <Wallet className="size-3.5" />
                    {t("mkt.cmp.topUp")}
                  </Button>
                </div>
              )}
              {preview?.quiet && (
                <p className="rounded-lg border border-warning/40 bg-warning/8 p-2 text-[11px] leading-snug">
                  {t("mkt.cmp.quietHint")}
                </p>
              )}

              <div className="grid gap-2">
                <Button
                  onClick={submitNow}
                  disabled={busy || !affordable || recipients === 0 || when === "schedule"}
                >
                  <Send className="size-4" />
                  {t("mkt.cmp.send")}
                </Button>
                {when === "schedule" && (
                  <Button variant="outline" onClick={submitSchedule} disabled={busy || recipients === 0}>
                    <CalendarClock className="size-4" />
                    {t("mkt.cmp.scheduleBtn")}
                  </Button>
                )}
              </div>
              {recipients === 0 && (
                <p className="text-[11px] leading-snug text-muted-foreground">{t("mkt.cmp.noRecipients")}</p>
              )}
            </div>
          </Section>
        </div>
      </div>

      <Section title={t("mkt.cmp.history")} action={t("mkt.cmp.historyCount", { n: history?.length ?? 0 })} padded={false}>
        {history && history.length === 0 ? (
          <EmptyState
            icon={Megaphone}
            title={t("mkt.cmp.empty")}
            description={t("mkt.cmp.emptyBody")}
          />
        ) : (
          <ul className="divide-y">
            {(history ?? []).map((row) => (
              <li key={row.id} className="flex items-start justify-between gap-2 px-3.5 py-2.5">
                <div className="min-w-0">
                  <div className="truncate text-[12.5px] font-semibold">{row.name}</div>
                  <div className="text-[10.5px] text-muted-foreground">
                    {t("mkt.cmp.sentLine", { n: row.recipients, credits: row.credits })}
                    {row.sent_at ? ` · ${dateTime(row.sent_at)}` : row.scheduled_at ? ` · ${dateTime(row.scheduled_at)}` : ""}
                  </div>
                  {row.blocked_reason && (
                    <div className="text-[10.5px] text-muted-foreground">{row.blocked_reason}</div>
                  )}
                </div>
                <Badge variant={STATUS_VARIANT[row.status] ?? "muted"} size="sm">
                  {t(
                    row.status === "SENT"
                      ? "mkt.cmp.statusSent"
                      : row.status === "SCHEDULED"
                        ? "mkt.cmp.statusScheduled"
                        : row.status === "BLOCKED"
                          ? "mkt.cmp.statusBlocked"
                          : "mkt.cmp.statusDraft",
                  )}
                </Badge>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <TopUpDialog
        open={topUpOpen}
        onOpenChange={setTopUpOpen}
        ctx={ctx}
        needed={Math.max(credits - balance, 100)}
      />
    </div>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border p-2">
      <dt className="text-[9.5px] font-bold uppercase tracking-[0.1em] text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 font-display text-base font-bold tabular-nums">{value}</dd>
    </div>
  );
}

/**
 * The top-up, as a placeholder with an honest label.
 *
 * A mobile-money collection needs a merchant account and a callback; this build
 * does not pretend to have one. It records the purchase against the wallet so the
 * campaign arithmetic is exercised, and says on the tin that the money is not
 * actually being collected yet.
 */
function TopUpDialog({
  open,
  onOpenChange,
  ctx,
  needed,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  ctx: MarketingCtx;
  needed: number;
}) {
  const { t } = useI18n();
  const [credits, setCredits] = React.useState<number | null>(needed);
  const [busy, setBusy] = React.useState(false);

  async function pay() {
    if (!credits) return;
    setBusy(true);
    try {
      const balance = await topUpCredits(ctx, credits, `momo-${Date.now().toString(36)}`);
      toast.success(t("mkt.cmp.topUpDone", { n: balance }));
      onOpenChange(false);
    } catch {
      toast.error(t("mkt.err.generic"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("mkt.cmp.topUpTitle")}</DialogTitle>
          <DialogDescription>{t("mkt.cmp.topUpBody")}</DialogDescription>
        </DialogHeader>
        <div>
          <Label htmlFor="topup-credits">{t("mkt.cmp.creditsField")}</Label>
          <NumericInput
            id="topup-credits"
            value={credits}
            onValueChange={setCredits}
            min={0}
            max={100000}
            stepper
          />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t("mkt.cancel")}
          </Button>
          <Button onClick={pay} disabled={busy || !credits}>
            {t("mkt.cmp.payMomo")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
