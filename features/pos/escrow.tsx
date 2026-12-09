"use client";

import * as React from "react";
import {
  Copy,
  KeyRound,
  Link2,
  MessageCircle,
  ReceiptText,
  ShieldCheck,
  Truck,
} from "lucide-react";
import { toast } from "sonner";
import { useSession } from "@/components/providers/session-provider";
import { useI18n } from "@/lib/i18n/provider";
import { useFormat } from "@/lib/i18n/format";
import { confirmEscrowDelivery, PosError } from "@/lib/db/pos";
import { escrowLink } from "@/lib/pos/receipt";
import { prettyPhone, ugx } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Section } from "@/components/shared/section";
import { EmptyState } from "@/components/shared/bits";
import type { EscrowTransaction } from "@/types/domain";

/** Only the seeded demo orders carry a published PIN, so the flow can be tried. */
const DEMO_PINS: Record<string, string> = {
  esc_1: "482913",
  esc_2: "705264",
  esc_4: "918347",
};

/* -------------------------------------------------------------------------- */
/* Share sheet shown right after the order is created                          */
/* -------------------------------------------------------------------------- */

export function EscrowShareDialog({
  data,
  onClose,
  onDone,
  onViewReceipt,
}: {
  data: { pin: string; orderRef: string; escrow: EscrowTransaction } | null;
  onClose: () => void;
  onDone: () => void;
  onViewReceipt?: () => void;
}) {
  const { t } = useI18n();
  const { business } = useSession();
  if (!data) return null;

  const link = escrowLink(data.orderRef, business?.id);
  // The buyer reads this on WhatsApp, so it is written in the shop's language.
  const message = [
    t("escrow.msgFrom", { shop: business?.name ?? "" }),
    t("escrow.msgReserved", { name: data.escrow.buyer_name, ref: data.orderRef }),
    "",
    t("escrow.msgAmount", { amount: ugx(data.escrow.amount) }),
    t("escrow.msgLink", { link }),
    t("escrow.msgPin", { pin: data.pin }),
    "",
    t("escrow.msgNote"),
  ].join("\n");

  const whatsapp = `https://wa.me/${data.escrow.buyer_phone.startsWith("256") ? data.escrow.buyer_phone : `256${data.escrow.buyer_phone.replace(/^0/, "")}`}?text=${encodeURIComponent(message)}`;

  const copy = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(t("common.copied", { what: label }));
    } catch {
      toast.error(t("err.clipboard"));
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) (onViewReceipt ?? onDone)();
      }}
    >
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <span className="flex size-7 items-center justify-center rounded-full bg-info/15 text-info">
              <ShieldCheck className="size-4" />
            </span>
            {t("pos.escrowCreated")}
          </DialogTitle>
          <DialogDescription>{t("pos.escrowPinHint")}</DialogDescription>
        </DialogHeader>

        <div className="rounded-lg border border-info/30 bg-info/[0.06] p-3 text-center">
          <div className="text-[9.5px] font-bold uppercase tracking-[0.18em] text-info">
            {t("pos.deliveryPin")}
          </div>
          <div className="mt-1 font-display text-[34px] font-bold leading-none tracking-[0.18em] tabular">
            {data.pin}
          </div>
          <div className="mt-1 text-[10.5px] text-muted-foreground">
            {t("pos.orderRef")} {data.orderRef} · {ugx(data.escrow.amount)}
          </div>
        </div>

        <div>
          <Label className="text-[11px]">{t("pos.orderLink")}</Label>
          <div className="mt-1 flex gap-1.5">
            <Input readOnly value={link} className="h-10 font-mono text-[11px]" />
            <Button
              type="button"
              variant="outline"
              onClick={() => copy(link, t("pos.orderLink"))}
              className="shrink-0"
              aria-label={t("pos.copyLink")}
            >
              <Copy className="size-4" />
            </Button>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <a
            href={whatsapp}
            target="_blank"
            rel="noreferrer"
            className="inline-flex h-11 items-center justify-center gap-1.5 rounded-lg border border-success/40 bg-success/10 text-[12.5px] font-semibold text-success hover:bg-success/15"
          >
            <MessageCircle className="size-4" />
            {t("pos.shareBuyer")}
          </a>
          <Button variant="outline" onClick={onViewReceipt ?? onDone} className="gap-1.5">
            <ReceiptText className="size-4" />
            {t("sell.receipt")}
          </Button>
        </div>

        <div className="flex items-center justify-center">
          <button
            type="button"
            onClick={() => copy(data.pin, t("pos.deliveryPin"))}
            className="inline-flex h-9 items-center gap-1 rounded-md px-2 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <Copy className="size-3" />
            {t("pos.deliveryPin")}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/* -------------------------------------------------------------------------- */
/* Queue + PIN confirmation                                                    */
/* -------------------------------------------------------------------------- */

export function EscrowQueue({
  escrows,
  onReleased,
}: {
  escrows: EscrowTransaction[];
  onReleased?: () => void;
}) {
  const { t } = useI18n();
  const fmt = useFormat();
  const { business, branch, staff, role } = useSession();
  const [target, setTarget] = React.useState<EscrowTransaction | null>(null);
  const [pin, setPin] = React.useState("");
  const [busy, setBusy] = React.useState(false);

  async function release() {
    if (!target || !business || !branch || !staff) return;
    setBusy(true);
    try {
      const res = await confirmEscrowDelivery({
        ctx: { business_id: business.id, branch_id: branch.id, staff, role },
        escrow: target,
        pin,
        confirmedBy: "rider",
      });
      toast.success(t("pos.released", { amount: ugx(res.amount) }), {
        description: `${target.order_ref} · ${target.buyer_name}`,
      });
      setTarget(null);
      setPin("");
      onReleased?.();
    } catch (err) {
      const message = err instanceof PosError ? err.message : "Could not release funds";
      toast.error(err instanceof PosError && err.message.includes("PIN") ? t("pos.wrongPin") : message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Section
        title={t("pos.escrowQueue")}
        action={escrows.length ? String(escrows.length) : undefined}
        padded={escrows.length > 0}
      >
        {escrows.length === 0 ? (
          <div className="p-3.5">
            <EmptyState
              title={t("pos.escrowQueueEmpty")}
              description={t("pos.escrowQueueEmptyHint")}
              icon={Truck}
            />
          </div>
        ) : (
          <ul className="divide-y">
            {escrows.map((escrow) => (
              <li key={escrow.id} className="flex items-center gap-2.5 py-2 first:pt-0 last:pb-0">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-info/12 text-info">
                  <Truck className="size-4" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-[12.5px] font-bold leading-tight">
                      {escrow.buyer_name}
                    </span>
                    <span className="shrink-0 rounded bg-muted px-1 font-mono text-[9px] font-bold text-muted-foreground">
                      {escrow.order_ref}
                    </span>
                  </div>
                  <div className="mt-0.5 flex items-center gap-1.5 truncate text-[10px] text-muted-foreground">
                    <span>{prettyPhone(escrow.buyer_phone)}</span>
                    <span className="size-[3px] rounded-full bg-border" />
                    <span>{t("pos.heldSince", { time: fmt.ago(escrow.held_at) })}</span>
                    {escrow.courier && (
                      <>
                        <span className="size-[3px] rounded-full bg-border" />
                        <span className="truncate">{escrow.courier}</span>
                      </>
                    )}
                  </div>
                </div>
                <div className="shrink-0 text-right">
                  <div className="text-[12px] font-bold tabular">{ugx(escrow.amount)}</div>
                  <button
                    type="button"
                    onClick={() => {
                      setTarget(escrow);
                      setPin("");
                    }}
                    className="mt-1 inline-flex h-8 items-center gap-1 rounded-md border border-info/40 bg-info/10 px-2 text-[10px] font-bold text-info hover:bg-info/15"
                  >
                    <KeyRound className="size-3" />
                    {t("pos.confirmDelivery")}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Dialog open={Boolean(target)} onOpenChange={(open) => !open && setTarget(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <span className="flex size-7 items-center justify-center rounded-lg bg-info/15 text-info">
                <KeyRound className="size-4" />
              </span>
              {t("pos.confirmDelivery")}
            </DialogTitle>
            <DialogDescription>
              {target ? `${target.buyer_name} · ${target.order_ref} · ${ugx(target.amount)}` : ""}
            </DialogDescription>
          </DialogHeader>

          <div>
            <Label htmlFor="escrow-pin">{t("pos.enterPin")}</Label>
            <Input
              id="escrow-pin"
              value={pin}
              onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 6))}
              inputMode="numeric"
              autoFocus
              placeholder="••••••"
              className="mt-1.5 h-14 text-center font-display text-[24px] tracking-[0.35em] tabular"
            />
            {target && DEMO_PINS[target.id] && (
              <p className="mt-1.5 rounded bg-muted/60 px-2 py-1 text-center font-mono text-[10.5px] text-muted-foreground">
                {t("pos.demoPin", { pin: DEMO_PINS[target.id] })}
              </p>
            )}
          </div>

          <div className="flex items-center gap-1.5 rounded-lg bg-muted/50 px-2 py-1.5 text-[10px] leading-snug text-muted-foreground">
            <Link2 className="size-3 shrink-0" />
            {escrowLink(target?.order_ref ?? "", business?.id)}
          </div>

          <div className="flex gap-2">
            <Button variant="outline" onClick={() => setTarget(null)} className="flex-1">
              {t("common.cancel")}
            </Button>
            <Button
              onClick={release}
              disabled={pin.length !== 6 || busy}
              className={cn("flex-1 gap-1.5")}
            >
              <ShieldCheck className="size-4" />
              {t("pos.release")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
