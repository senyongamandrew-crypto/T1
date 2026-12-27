"use client";

/**
 * *Redeem reward* at the till.
 *
 * A customer reads six characters off their phone; the cashier types them and
 * hands over the offer. The button only appears when the shop's plan carries the
 * marketing module, and it never charges the bill — a welcome reward is a gift the
 * owner already promised, so it is recorded as a redemption, not as a discount.
 *
 * The validation is not here. `redeemReward` re-reads the code inside a
 * transaction and refuses it if it is spent, expired or another shop's — this file
 * is the keyboard and the receipt.
 */

import * as React from "react";
import { Check, Gift, Loader2, Ticket } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/lib/i18n/provider";
import { redeemReward, type MarketingCtx } from "@/lib/db/marketing";
import { formatRewardCode, normaliseRewardCode } from "@/lib/marketing/rewards";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

export function RedeemRewardButton({
  ctx,
  shiftId,
}: {
  ctx: MarketingCtx;
  shiftId: string | null;
}) {
  const { t } = useI18n();
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        <Gift className="size-3.5" />
        {t("pos.redeem")}
      </Button>
      <RedeemDialog open={open} onOpenChange={setOpen} ctx={ctx} shiftId={shiftId} />
    </>
  );
}

function RedeemDialog({
  open,
  onOpenChange,
  ctx,
  shiftId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  ctx: MarketingCtx;
  shiftId: string | null;
}) {
  const { t } = useI18n();
  const [code, setCode] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [done, setDone] = React.useState<{ code: string; name: string; label: string } | null>(null);

  const normal = normaliseRewardCode(code);

  React.useEffect(() => {
    if (!open) {
      setCode("");
      setDone(null);
    }
  }, [open]);

  async function submit() {
    if (!normal) {
      toast.error(t("pos.redeemBad"));
      return;
    }
    setBusy(true);
    try {
      const reward = await redeemReward({ ...ctx, shift_id: shiftId }, normal);
      setDone({ code: reward.code, name: reward.customer_name, label: reward.reward_label });
      toast.success(t("pos.redeemOk", { code: formatRewardCode(reward.code), name: reward.customer_name }));
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      toast.error(t("pos.redeemBad"), { description: message || undefined });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("pos.redeemTitle")}</DialogTitle>
          <DialogDescription>{t("pos.redeemBody")}</DialogDescription>
        </DialogHeader>

        {done ? (
          <div className="rounded-lg border bg-muted/30 p-3 text-center">
            <span className="mx-auto flex size-10 items-center justify-center rounded-full bg-brand/12 text-brand">
              <Check className="size-5" aria-hidden />
            </span>
            <div className="mt-2 font-display text-2xl font-bold tracking-[0.1em]">{formatRewardCode(done.code)}</div>
            <div className="mt-0.5 text-[12.5px] font-semibold">{done.name}</div>
            <p className="mt-1 text-[11.5px] leading-snug text-muted-foreground">{done.label}</p>
          </div>
        ) : (
          <div className="space-y-3">
            <div>
              <Label htmlFor="reward-code">{t("pos.redeemCode")}</Label>
              <Input
                id="reward-code"
                value={code}
                onChange={(event) => setCode(event.target.value.toUpperCase().slice(0, 8))}
                onKeyDown={(event) => {
                  if (event.key === "Enter") void submit();
                }}
                placeholder="HAX-4K9"
                className="text-center font-display text-lg font-bold tracking-[0.14em]"
                autoFocus
                autoComplete="off"
                spellCheck={false}
              />
              <p className="mt-1 text-[10.5px] leading-snug text-muted-foreground">
                {shiftId ? t("pos.redeemShiftOk") : t("pos.redeemShift")}
              </p>
            </div>
            {!shiftId && (
              <p className="flex items-start gap-1.5 rounded-lg border border-warning/40 bg-warning/8 p-2 text-[11px] leading-snug">
                <Ticket className="mt-px size-3.5 shrink-0" aria-hidden />
                {t("pos.redeemNoShift")}
              </p>
            )}
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {done ? t("pos.redeemClose") : t("mkt.cancel")}
          </Button>
          {!done && (
            <Button onClick={submit} disabled={busy || !normal}>
              {busy ? <Loader2 className="size-4 animate-spin" /> : <Gift className="size-4" />}
              {t("pos.redeemSubmit")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
