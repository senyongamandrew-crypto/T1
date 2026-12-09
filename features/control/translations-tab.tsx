"use client";

/**
 * Regional language governance.
 *
 * Shops propose a better Luganda (or Runyankole, Acholi, Lugbara…) word; the
 * founder or support decides. Approving here marks the suggestion reviewed — the
 * pack itself still ships through the language files, so no shop's app can change
 * under it because of one crowd vote.
 */
import * as React from "react";
import { Check, Languages, Loader2, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EmptyState } from "@/components/shared/bits";
import { Section } from "@/components/shared/section";
import { useControlSession } from "@/components/control/control-gate";
import { useI18n } from "@/lib/i18n/provider";
import { useFormat } from "@/lib/i18n/format";
import {  } from "@/lib/format";
import { languageOf } from "@/locales/languages";
import { reviewTranslation } from "@/lib/control/repository";
import type { TranslationState } from "@/types/control";
import type { ControlData } from "./control-screen";

const FILTERS: (TranslationState | "all")[] = ["pending", "approved", "rejected", "all"];

export function TranslationsTab({ data, reload }: { data: ControlData; reload: (o?: { silent?: boolean }) => Promise<void> }) {
  const { t } = useI18n();
  const fmt = useFormat();
  const { canOperate } = useControlSession();
  const [filter, setFilter] = React.useState<TranslationState | "all">("pending");
  const [note, setNote] = React.useState("");
  const [busy, setBusy] = React.useState<string | null>(null);

  const rows = data.translations.filter((row) => (filter === "all" ? true : row.status === filter));
  const pending = data.translations.filter((row) => row.status === "pending").length;

  const review = async (id: string, approve: boolean) => {
    setBusy(id);
    try {
      await reviewTranslation(id, approve, note || undefined);
      setNote("");
      await reload({ silent: true });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-1.5">
        {FILTERS.map((value) => {
          const active = filter === value;
          return (
            <button
              key={value}
              type="button"
              onClick={() => setFilter(value)}
              className={[
                "rounded-md border px-2 py-1 text-[11px] font-bold",
                active ? "border-brand bg-brand-soft text-brand-ink" : "border-border bg-card text-muted-foreground hover:text-foreground",
              ].join(" ")}
            >
              {value === "all" ? t("control.filterAll") : t(stateKey(value))}
            </button>
          );
        })}
        <span className="ml-auto text-[10.5px] font-semibold text-muted-foreground">
          {t("control.translationsPending", { n: pending })}
        </span>
      </div>

      <Section title={t("control.reviewNote")}>
        <Input
          value={note}
          onChange={(event) => setNote(event.target.value.slice(0, 160))}
          placeholder={t("control.reviewNoteHint")}
          className="h-10 text-[12px]"
          aria-label={t("control.reviewNote")}
        />
        <p className="mt-1 text-[10px] leading-snug text-muted-foreground">{t("control.translationsNote")}</p>
      </Section>

      {rows.length === 0 ? (
        <EmptyState icon={Languages} title={t("control.translationsEmpty")} description={t("control.translationsEmptyBody")} />
      ) : (
        <div className="grid gap-2 lg:grid-cols-2">
          {rows.map((row) => {
            const language = languageOf(row.locale);
            return (
              <article key={row.id} className="hax-card flex flex-col gap-2 p-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-display text-[13px] font-bold">{language.native}</span>
                      <span className="text-[10px] text-muted-foreground">{language.english}</span>
                      <Badge variant={row.status === "pending" ? "warning" : row.status === "approved" ? "success" : "danger"} size="sm">
                        {t(stateKey(row.status))}
                      </Badge>
                    </div>
                    <p className="mt-0.5 font-mono text-[10px] text-muted-foreground">{row.key}</p>
                  </div>
                  <span className="shrink-0 text-[10px] text-muted-foreground">{fmt.ago(row.created_at)}</span>
                </div>

                <div className="rounded-md border bg-muted/30 px-2.5 py-1.5">
                  <p className="text-[9.5px] font-bold uppercase tracking-[0.08em] text-muted-foreground">{t("control.currentValue")}</p>
                  <p className="text-[11.5px] leading-snug">{row.current_value ?? t("control.noCurrentValue")}</p>
                </div>
                <div className="rounded-md border border-brand/40 bg-brand-soft px-2.5 py-1.5">
                  <p className="text-[9.5px] font-bold uppercase tracking-[0.08em] text-brand-ink">{t("control.proposedValue")}</p>
                  <p className="text-[11.5px] font-semibold leading-snug text-brand-ink">{row.value}</p>
                </div>

                <p className="text-[10px] text-muted-foreground">
                  {row.submitted_name ?? t("control.anonymous")}
                  {row.business_name ? ` · ${row.business_name}` : ""}
                  {row.district ? ` · ${row.district}` : ""}
                  {row.agent_code ? ` · ${row.agent_code}` : ""}
                </p>

                {row.status === "pending" && canOperate ? (
                  <div className="flex gap-1.5">
                    <Button variant="brand" size="sm" className="flex-1" disabled={busy !== null} onClick={() => void review(row.id, true)}>
                      {busy === row.id ? <Loader2 className="animate-spin" /> : <Check />}
                      {t("control.approve")}
                    </Button>
                    <Button variant="outline" size="sm" className="flex-1" disabled={busy !== null} onClick={() => void review(row.id, false)}>
                      <X />
                      {t("control.reject")}
                    </Button>
                  </div>
                ) : row.review_note ? (
                  <p className="text-[10px] italic text-muted-foreground">{row.review_note}</p>
                ) : null}
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}

function stateKey(state: TranslationState) {
  if (state === "approved") return "control.stateApproved" as const;
  if (state === "rejected") return "control.stateRejected" as const;
  return "control.statePending" as const;
}
