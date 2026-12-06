"use client";

/**
 * The reconciler.
 *
 * Paste the SMS, read what the parser found, and decide which record the money
 * belongs to. The rule the whole screen is built around: nothing is applied
 * until a human confirms, and "personal" is a first-class answer — because
 * money that isn't the shop's must never land in the shop's books.
 */

import * as React from "react";
import {
  ArrowDownLeft,
  Check,
  ClipboardPaste,
  MessageSquareText,
  Smartphone,
  Sparkles,
  TriangleAlert,
  UserRound,
  Wallet,
} from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/lib/i18n/provider";
import { useSession } from "@/components/providers/session-provider";
import { prettyPhone, ugx } from "@/lib/format";
import { cn } from "@/lib/utils";
import { parseMomoSms, needsReview, type ParsedMomo } from "@/lib/ledgers/parse-momo";
import { matchMomo, isConfident, type MatchCandidate, type MatchReasonCode } from "@/lib/ledgers/match-momo";
import {
  applyMomoMatch,
  ignoreMomoMessage,
  saveMomoMessage,
  LedgerError,
  type MatchSelection,
} from "@/lib/db/ledgers";
import type { MomoMessage } from "@/types/domain";
import type { LedgersData } from "./use-ledgers-data";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";

const SAMPLES = [
  "Y'ello. You have received UGX 85,000 from NAMUKASA SARAH 256772345678. Ref: MP882134905. Your new balance is UGX 1,254,300. Fee UGX 850.",
  "Airtel Money: You have received UGX 30,000 from 0759887665 AISHA NABIRYE. TID 7734100221. Balance UGX 486,000.",
  "Y'ello. You have received UGX 120,000 from Ssemakula Andrew 256772401882. Ref: MP771002344. Your new balance is UGX 3,120,400.",
];

export function MomoTab({ data }: { data: LedgersData }) {
  const { t } = useI18n();
  const { business, branch, staff, role, requirePermission } = useSession();

  const [text, setText] = React.useState("");
  const [parsed, setParsed] = React.useState<ParsedMomo | null>(null);
  const [candidates, setCandidates] = React.useState<MatchCandidate[]>([]);
  const [selected, setSelected] = React.useState<MatchSelection | null>(null);
  const [existing, setExisting] = React.useState<MomoMessage | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [filter, setFilter] = React.useState<"all" | "todo" | "matched">("all");

  const ctx = business && branch && staff ? { business_id: business.id, branch_id: branch.id, staff, role } : null;

  const analyse = (raw: string) => {
    const result = parseMomoSms(raw);
    setParsed(result);
    setExisting(null);
    if (!result.recognised) {
      setCandidates([]);
      setSelected(null);
      return;
    }
    const matches = matchMomo(result, {
      openSales: data.openSales,
      customers: data.customers,
      balances: data.balances,
      staffPhones: staff ? [staff.phone] : [],
      staffNames: staff ? [staff.full_name] : [],
      businessPhones: business?.phone ? [business.phone] : [],
      businessName: business?.name ?? null,
    });
    setCandidates(matches);
    setSelected(isConfident(matches[0]) ? ({ kind: matches[0].kind, id: matches[0].id } as MatchSelection) : null);
  };

  const reset = () => {
    setText("");
    setParsed(null);
    setCandidates([]);
    setSelected(null);
    setExisting(null);
    setBusy(false);
  };

  const paste = async () => {
    try {
      const clip = await navigator.clipboard.readText();
      if (!clip.trim()) {
        toast.error("Clipboard is empty.");
        return;
      }
      setText(clip);
      analyse(clip);
    } catch {
      toast.error("The browser will not share the clipboard — paste into the box instead.");
    }
  };

  const confirm = async () => {
    if (!ctx || !parsed || !selected) return;
    if (!requirePermission("momo.reconcile")) return;
    setBusy(true);
    try {
      let message = existing;
      if (!message) {
        try {
          message = await saveMomoMessage({ ctx, raw: text, parsed });
        } catch (err) {
          if (err instanceof LedgerError && err.code === "duplicate") {
            const row = data.momo.find(
              (m) => m.transaction_id?.toUpperCase() === parsed.transaction_id?.toUpperCase(),
            );
            if (!row) throw err;
            message = row;
            toast.info(t("led.duplicate"), { description: row.transaction_id ?? "" });
          } else {
            throw err;
          }
        }
      }

      const result = await applyMomoMatch({ ctx, message, match: selected });
      if (result.kind === "personal") {
        toast.success(t("led.appliedPersonal"));
      } else {
        toast.success(t("led.applied", { label: result.label }), {
          description: result.remaining !== null ? t("led.outstanding", { amount: ugx(result.remaining) }) : undefined,
        });
      }
      reset();
    } catch (err) {
      toast.error(err instanceof LedgerError ? err.message : "Could not reconcile this message.");
    } finally {
      setBusy(false);
    }
  };

  const saveForReview = async () => {
    if (!ctx || !parsed) return;
    if (!requirePermission("momo.reconcile")) return;
    setBusy(true);
    try {
      await saveMomoMessage({ ctx, raw: text, parsed, status: "needs_review" });
      toast.success(t("led.savedReview"));
      reset();
    } catch (err) {
      toast.error(err instanceof LedgerError ? err.message : "Could not save the message.");
    } finally {
      setBusy(false);
    }
  };

  const markPersonal = async (message: MomoMessage) => {
    if (!ctx) return;
    if (!requirePermission("momo.reconcile")) return;
    await ignoreMomoMessage({ ctx, message, reason: "Personal transfer — kept out of the business" });
    toast.success(t("led.appliedPersonal"));
  };

  const reasonLabel = (code: MatchReasonCode) =>
    ({
      own_number: t("led.reasonOwn"),
      own_name: t("led.reasonOwn"),
      exact_amount: t("led.reasonExact"),
      partial_amount: t("led.reasonPartial"),
      over_amount: t("led.reasonOver"),
      phone_match: t("led.reasonPhone"),
      name_match: t("led.reasonName"),
      recent_sale: t("led.reasonRecent"),
      overdue: t("led.reasonOverdue"),
      no_identity: t("led.reasonNoId"),
    })[code];

  const filtered = data.momo.filter((m) => {
    if (filter === "todo") return m.status === "parsed" || m.status === "needs_review";
    if (filter === "matched") return m.status === "matched";
    return true;
  });

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        <Mini label={t("led.statusReview")} value={data.momoCounts.needs_review} tone="danger" />
        <Mini label={t("led.statusParsed")} value={data.momoCounts.parsed} tone="warning" />
        <Mini label={t("led.statusMatched")} value={data.momoCounts.matched} tone="success" />
        <Mini label={t("led.statusIgnored")} value={data.momoCounts.ignored} tone="muted" />
      </div>

      {/* ------------------------------------------------------- paste box */}
      <div className="hax-card overflow-hidden">
        <header className="flex items-center gap-2 border-b px-3.5 py-2.5">
          <MessageSquareText className="size-4 text-muted-foreground" />
          <h3 className="font-display text-[13px] font-bold">{t("led.momoTitle")}</h3>
        </header>

        <div className="space-y-2 p-3">
          <p className="text-[11px] leading-snug text-muted-foreground">{t("led.momoDesc")}</p>
          <textarea
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              if (parsed) setParsed(null);
            }}
            rows={4}
            placeholder="Y'ello. You have received UGX 85,000 from NAMUKASA SARAH 256772345678. Ref: MP882134905…"
            className="w-full rounded-lg border-2 border-input bg-card px-3 py-2 font-mono text-[11.5px] leading-relaxed outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
          />
          <div className="flex flex-wrap items-center gap-1.5">
            <Button size="sm" onClick={() => analyse(text)} disabled={!text.trim()} className="h-9 gap-1.5">
              <Sparkles className="size-3.5" />
              {t("led.parse")}
            </Button>
            <Button size="sm" variant="outline" onClick={paste} className="h-9 gap-1.5">
              <ClipboardPaste className="size-3.5" />
              {t("led.paste")}
            </Button>
            <button
              type="button"
              onClick={() => {
                const sample = SAMPLES[data.momo.length % SAMPLES.length];
                setText(sample);
                analyse(sample);
              }}
              className="text-[10.5px] font-semibold text-muted-foreground underline decoration-dotted underline-offset-2 hover:text-foreground"
            >
              {t("led.sample")}
            </button>
            {text && (
              <button
                type="button"
                onClick={reset}
                className="ml-auto text-[10.5px] font-semibold text-muted-foreground hover:text-foreground"
              >
                {t("led.clearText")}
              </button>
            )}
          </div>
        </div>

        {parsed && (
          <div className="space-y-3 border-t bg-muted/30 p-3">
            {/* extracted fields */}
            <div className="grid grid-cols-2 gap-2">
              <Field label={t("led.amountRead")} value={parsed.amount !== null ? ugx(parsed.amount) : "—"} strong />
              <Field label={t("led.sender")} value={parsed.sender_name ?? "—"} sub={parsed.sender_phone ? prettyPhone(parsed.sender_phone) : undefined} />
              <Field label={t("led.txn")} value={parsed.transaction_id ?? "—"} mono />
              <Field
                label={t("led.detected")}
                value={`${parsed.provider === "mtn" ? "MTN MoMo" : "Airtel Money"} · ${parsed.direction === "in" ? "in" : "out"}`}
                sub={parsed.fee ? `${t("led.feeRead")} ${ugx(parsed.fee)}` : undefined}
              />
            </div>

            <div className="flex items-center gap-2">
              <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
                <div
                  className={cn(
                    "h-full rounded-full",
                    parsed.confidence >= 0.85 ? "bg-success" : parsed.confidence >= 0.6 ? "bg-warning" : "bg-destructive",
                  )}
                  style={{ width: `${Math.round(parsed.confidence * 100)}%` }}
                />
              </div>
              <span className="text-[10px] font-bold tabular text-muted-foreground">
                {t("led.confidence")} {Math.round(parsed.confidence * 100)}%
              </span>
              {needsReview(parsed) && (
                <Badge variant="danger" size="sm">
                  <TriangleAlert className="size-3" />
                  {t("led.needsReviewShort")}
                </Badge>
              )}
            </div>

            {/* match candidates */}
            <div>
              <p className="mb-1.5 text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                {t("led.matchTitle")}
              </p>
              <div className="space-y-1.5">
                {candidates.map((candidate) => {
                  const on = selected?.kind === candidate.kind && selected.id === candidate.id;
                  return (
                    <button
                      key={`${candidate.kind}_${candidate.id}`}
                      type="button"
                      onClick={() => setSelected({ kind: candidate.kind, id: candidate.id } as MatchSelection)}
                      className={cn(
                        "flex w-full items-start gap-2 rounded-lg border p-2 text-left transition-colors",
                        on ? "border-foreground bg-card ring-1 ring-foreground/20" : "bg-card/60 hover:border-foreground/30",
                      )}
                    >
                      <span
                        className={cn(
                          "mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md border-2",
                          on ? "border-success bg-success text-white" : "border-input",
                        )}
                      >
                        {on ? (
                          <Check className="size-3.5" />
                        ) : candidate.kind === "personal" ? (
                          <UserRound className="size-3.5" />
                        ) : candidate.kind === "sale" ? (
                          <ArrowDownLeft className="size-3.5" />
                        ) : (
                          <Wallet className="size-3.5" />
                        )}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5">
                          <span className="truncate text-[12px] font-semibold">{candidate.label}</span>
                          <Badge variant="muted" size="sm">
                            {candidate.kind === "sale"
                              ? t("led.matchSale")
                              : candidate.kind === "kukopa"
                                ? t("led.matchKukopa")
                                : t("led.matchPersonal")}
                          </Badge>
                        </span>
                        <span className="mt-0.5 flex flex-wrap items-center gap-1 text-[9.5px] text-muted-foreground">
                          {candidate.amount_due !== null && (
                            <span className="font-semibold">{t("led.outstanding", { amount: ugx(candidate.amount_due) })}</span>
                          )}
                          {candidate.reasons.slice(0, 3).map((reason) => (
                            <span key={reason} className="rounded bg-muted px-1 py-0.5">
                              {reasonLabel(reason)}
                            </span>
                          ))}
                        </span>
                      </span>
                      <span className="shrink-0 text-[10px] font-bold tabular text-muted-foreground">
                        {candidate.score}
                      </span>
                    </button>
                  );
                })}

                {candidates.length === 0 && (
                  <p className="rounded-lg border border-dashed p-2 text-[11px] text-muted-foreground">
                    {t("led.matchNone")}
                  </p>
                )}

                <button
                  type="button"
                  onClick={() => setSelected({ kind: "personal", id: "personal" })}
                  className={cn(
                    "flex w-full items-center gap-2 rounded-lg border p-2 text-left transition-colors",
                    selected?.kind === "personal"
                      ? "border-foreground bg-card ring-1 ring-foreground/20"
                      : "bg-card/60 hover:border-foreground/30",
                  )}
                >
                  <span
                    className={cn(
                      "flex size-7 shrink-0 items-center justify-center rounded-md border-2",
                      selected?.kind === "personal" ? "border-success bg-success text-white" : "border-input",
                    )}
                  >
                    {selected?.kind === "personal" ? <Check className="size-3.5" /> : <UserRound className="size-3.5" />}
                  </span>
                  <span className="text-[12px] font-semibold">{t("led.markPersonal")}</span>
                  <span className="ml-auto text-[9.5px] text-muted-foreground">0</span>
                </button>
              </div>
            </div>

            <div className="flex gap-1.5">
              <Button onClick={confirm} disabled={busy || !selected} className="flex-1 gap-1.5">
                <Check className="size-4" />
                {t("led.confirmMatch")}
              </Button>
              <Button variant="outline" onClick={saveForReview} disabled={busy}>
                {t("led.saveReview")}
              </Button>
            </div>
          </div>
        )}
      </div>

      {/* ---------------------------------------------------- message list */}
      <div className="hax-card overflow-hidden">
        <header className="flex items-center justify-between gap-2 border-b px-3.5 py-2.5">
          <h3 className="flex items-center gap-2 font-display text-[13px] font-bold">
            <Smartphone className="size-4 text-muted-foreground" />
            {t("led.msgList")}
          </h3>
          <span className="text-[10.5px] font-semibold text-muted-foreground">{ugx(data.momoInMonth)}</span>
        </header>

        <div className="border-b px-3 py-2">
          <Tabs value={filter} onValueChange={(v) => setFilter(v as typeof filter)}>
            <TabsList className="h-9 w-full">
              <TabsTrigger value="all" className="flex-1 text-[11.5px]">
                {t("led.all")}
              </TabsTrigger>
              <TabsTrigger value="todo" className="flex-1 text-[11.5px]">
                {t("led.statusReview")}
              </TabsTrigger>
              <TabsTrigger value="matched" className="flex-1 text-[11.5px]">
                {t("led.statusMatched")}
              </TabsTrigger>
            </TabsList>
          </Tabs>
        </div>

        {filtered.length === 0 ? (
          <p className="px-3 py-6 text-center text-[12px] text-muted-foreground">{t("led.msgEmpty")}</p>
        ) : (
          <ul className="divide-y">
            {filtered.slice(0, 25).map((message) => (
              <li key={message.id} className="px-3 py-2.5">
                <div className="flex items-start gap-2">
                  <span
                    className={cn(
                      "mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg text-[9px] font-bold",
                      message.provider === "mtn" ? "bg-mtn/25 text-[#6b4e00]" : "bg-airtel/12 text-airtel",
                    )}
                  >
                    {message.provider === "mtn" ? "MTN" : "AIR"}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="truncate text-[12px] font-semibold">
                        {message.sender_name ?? prettyPhone(message.sender_phone) ?? "Unknown"}
                      </span>
                      <span className="shrink-0 text-[12.5px] font-bold tabular">
                        {message.amount !== null ? ugx(message.amount) : "—"}
                      </span>
                    </div>
                    <div className="mt-0.5 flex items-center gap-1.5 text-[9.5px] text-muted-foreground">
                      <span className="font-mono">{message.transaction_id ?? "no ref"}</span>
                      <span>·</span>
                      <span>{Math.round(message.confidence * 100)}%</span>
                      <Badge
                        variant={
                          message.status === "matched"
                            ? "success"
                            : message.status === "ignored"
                              ? "muted"
                              : message.status === "needs_review"
                                ? "danger"
                                : "warning"
                        }
                        size="sm"
                        className="ml-auto"
                      >
                        {message.status === "matched"
                          ? t("led.statusMatched")
                          : message.status === "ignored"
                            ? t("led.statusIgnored")
                            : message.status === "needs_review"
                              ? t("led.statusReview")
                              : t("led.statusParsed")}
                      </Badge>
                    </div>

                    {(message.status === "parsed" || message.status === "needs_review") && (
                      <div className="mt-1.5 flex gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setText(message.raw_text);
                            analyse(message.raw_text);
                            setExisting(message);
                            window.scrollTo({ top: 0, behavior: "smooth" });
                          }}
                          className="h-7 rounded-md border bg-card px-2 text-[10.5px] font-semibold hover:border-foreground/30"
                        >
                          {t("led.matchTitle").split("?")[0]}
                        </button>
                        <button
                          type="button"
                          onClick={() => void markPersonal(message)}
                          className="h-7 rounded-md border bg-card px-2 text-[10.5px] font-semibold text-muted-foreground hover:border-foreground/30 hover:text-foreground"
                        >
                          {t("led.markPersonal")}
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function Field({
  label,
  value,
  sub,
  strong,
  mono,
}: {
  label: string;
  value: string;
  sub?: string;
  strong?: boolean;
  mono?: boolean;
}) {
  return (
    <div className="rounded-lg border bg-card px-2 py-1.5">
      <p className="text-[9px] font-bold uppercase tracking-wide text-muted-foreground">{label}</p>
      <p
        className={cn(
          "truncate text-[12px]",
          strong ? "font-display text-[14px] font-bold tabular" : "font-semibold",
          mono && "font-mono text-[10.5px]",
        )}
      >
        {value}
      </p>
      {sub && <p className="truncate text-[9.5px] text-muted-foreground">{sub}</p>}
    </div>
  );
}

function Mini({ label, value, tone }: { label: string; value: number; tone: "danger" | "warning" | "success" | "muted" }) {
  const styles = {
    danger: "text-destructive",
    warning: "text-warning",
    success: "text-success",
    muted: "text-muted-foreground",
  }[tone];
  return (
    <div className="hax-card px-2.5 py-2">
      <p className="text-[9.5px] font-bold uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className={cn("font-display text-[17px] font-bold tabular", styles)}>{value}</p>
    </div>
  );
}
