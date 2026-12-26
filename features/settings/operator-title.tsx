"use client";

/**
 * What this shop calls the person at the counter.
 *
 * The category picks a sensible word — "Bartender" for a bar, "Dispenser" for a
 * pharmacy — and the owner can change it here whenever they like. It is stored
 * on the business, so every screen (team list, shift gate, on-shift banner,
 * audit labels) says the same thing without being told twice.
 */

import * as React from "react";
import { IdCard } from "lucide-react";
import { toast } from "sonner";
import { useSession } from "@/components/providers/session-provider";
import { useI18n } from "@/lib/i18n/provider";
import { updateBusiness } from "@/lib/db/settings";
import { useOperatorLabel } from "@/lib/hooks/use-operator-label";
import { cleanOperatorLabel } from "@/lib/staff/titles";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { cn } from "@/lib/utils";

export function OperatorTitleCard() {
  const { t } = useI18n();
  const { business, staff, can, refresh } = useSession();
  const { shopLabel, choices } = useOperatorLabel();
  const canManage = can("settings.manage") && Boolean(business && staff);

  const [draft, setDraft] = React.useState(shopLabel);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => setDraft(shopLabel), [shopLabel]);

  const clean = cleanOperatorLabel(draft);
  const changed = (clean ?? shopLabel) !== shopLabel;

  async function save(next: string) {
    if (!business || !staff) return;
    const value = cleanOperatorLabel(next);
    if (!value) {
      toast.error(t("operator.invalid"));
      return;
    }
    setBusy(true);
    try {
      await updateBusiness({
        business,
        patch: { operator_label: value },
        actor: staff,
      });
      await refresh();
      toast.success(t("operator.saved"), { description: value });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("err.save"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="hax-card overflow-hidden">
      <header className="flex items-center justify-between border-b px-3.5 py-2.5">
        <h2 className="flex items-center gap-2 font-display text-[13px] font-bold">
          <IdCard className="size-4 text-muted-foreground" />
          {t("operator.title")}
        </h2>
        {!canManage && (
          <span className="text-[10px] font-semibold text-muted-foreground">{t("settings.ownerOnly")}</span>
        )}
      </header>

      <div className="space-y-2.5 px-3.5 py-3">
        <p className="text-[11px] leading-snug text-muted-foreground">{t("operator.blurb")}</p>

        <div className="flex flex-wrap gap-1.5">
          {choices.map((choice) => (
            <button
              key={choice}
              type="button"
              disabled={!canManage || busy}
              onClick={() => {
                setDraft(choice);
                void save(choice);
              }}
              aria-pressed={shopLabel === choice}
              className={cn(
                "rounded-full border px-2.5 py-1 text-[11px] font-semibold transition-colors disabled:opacity-60",
                shopLabel === choice
                  ? "border-foreground bg-foreground text-background"
                  : "bg-card hover:border-foreground/40",
              )}
            >
              {choice}
            </button>
          ))}
        </div>

        {canManage ? (
          <div className="flex items-end gap-2">
            <div className="min-w-0 flex-1">
              <Label htmlFor="operator-custom" className="text-[10px] uppercase tracking-wide text-muted-foreground">
                {t("operator.custom")}
              </Label>
              <Input
                id="operator-custom"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                maxLength={24}
                placeholder={shopLabel}
                className="mt-1 h-10"
              />
            </div>
            <Button disabled={!changed || !clean || busy} onClick={() => void save(draft)}>
              {t("common.save")}
            </Button>
          </div>
        ) : (
          <p className="text-[11.5px] font-semibold">{shopLabel}</p>
        )}

        <p className="text-[10.5px] leading-snug text-muted-foreground">{t("operator.staffHint")}</p>
      </div>
    </section>
  );
}
