"use client";

/**
 * A feature phone on the screen — labelled as a demo, because it is one.
 *
 * The shortcode is a placeholder (see `lib/inventory/gateway.ts`): no carrier,
 * no airtime, nothing sent. What the screen proves is the gateway adapter's
 * menu tree and payload, so staff can be trained on the exact keys they will
 * press once a real SMS/USSD gateway is connected. The session logic lives in
 * lib/inventory/ussd.ts and is unit-tested; this file only paints it.
 */

import * as React from "react";
import { PhoneCall, X } from "lucide-react";
import { useI18n } from "@/lib/i18n/provider";
import { cn } from "@/lib/utils";
import {
  USSD_CODE,
  USSD_IS_PLACEHOLDER,
  startUssd,
  ussdInput,
  ussdOptions,
  ussdScreen,
  ussdSucceeded,
  type UssdState,
} from "@/lib/inventory/ussd";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "*", "0", "#"];

export function UssdDialog({
  open,
  onOpenChange,
  order,
  onSent,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  order: { poNo: string; supplierName: string; itemCount: number; total: number };
  onSent: () => void;
}) {
  const { t } = useI18n();
  const [state, setState] = React.useState<UssdState>(() => startUssd(order));
  const sentRef = React.useRef(false);

  // Depend on the order's fields, not the object: the parent re-creates the
  // object on every render, and resetting the session mid-dial would be absurd.
  const { poNo, supplierName, itemCount, total } = order;
  React.useEffect(() => {
    if (!open) return;
    sentRef.current = false;
    setState(startUssd({ poNo, supplierName, itemCount, total }));
  }, [open, poNo, supplierName, itemCount, total]);

  // The gateway takes a moment to push the order; simulate the wait so the
  // "Sending…" screen is visible rather than a flicker.
  React.useEffect(() => {
    if (state.step !== "sending") return;
    const timer = setTimeout(() => setState((s) => ussdInput(s, "tick")), 900);
    return () => clearTimeout(timer);
  }, [state.step]);

  React.useEffect(() => {
    if (state.step === "done" && !sentRef.current) {
      sentRef.current = true;
      onSent();
    }
  }, [state.step, onSent]);

  const press = (key: string) => setState((s) => ussdInput(s, key));
  const lines = ussdScreen(state);
  const options = ussdOptions(state);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xs border-0 bg-transparent p-0 shadow-none">
        <DialogHeader className="sr-only">
          <DialogTitle>{t("inv.ussdTitle")}</DialogTitle>
          <DialogDescription>{t("inv.ussdHint")}</DialogDescription>
        </DialogHeader>

        {USSD_IS_PLACEHOLDER && (
          <div className="mx-auto mb-1.5 flex w-full max-w-[290px] items-center justify-between gap-2">
            <Badge variant="muted" size="sm">
              {t("inv.ussdDemo")}
            </Badge>
            <span className="text-[9.5px] text-muted-foreground">{USSD_CODE}</span>
          </div>
        )}

        <div className="mx-auto w-full max-w-[290px] rounded-[28px] border-[6px] border-[#22201c] bg-[#22201c] p-2 shadow-2xl">
          {/* handset screen */}
          <div className="rounded-[16px] bg-[#d8e8c8] p-3 font-mono text-[12px] leading-[1.45] text-[#14210f]">
            <div className="mb-1 flex items-center justify-between text-[9px] uppercase tracking-wider opacity-70">
              <span>{USSD_IS_PLACEHOLDER ? "DEMO" : "MTN UG"}</span>
              <span>{state.step === "dial" ? "idle" : "session"}</span>
            </div>
            <div className="min-h-[132px] space-y-0.5">
              {lines.map((line, i) => (
                <p key={i} className={cn(i === 0 && "font-bold uppercase")}>
                  {line || "\u00A0"}
                </p>
              ))}
            </div>
            {state.step !== "dial" && state.step !== "done" && state.step !== "exit" && (
              <p className="mt-2 border-t border-[#14210f]/20 pt-1 text-[10px] opacity-70">
                {t("inv.ussdHint")}
              </p>
            )}
          </div>

          {/* keypad */}
          <div className="mt-2 grid grid-cols-3 gap-1.5">
            {state.step === "dial" ? (
              <button
                type="button"
                onClick={() => press("call")}
                className="col-span-3 flex h-12 items-center justify-center gap-2 rounded-lg bg-[#2f8f4e] text-[13px] font-bold text-white active:translate-y-px"
              >
                <PhoneCall className="size-4" />
                {t("inv.ussdDial", { code: USSD_CODE })}
              </button>
            ) : (
              KEYS.map((key) => {
                const option = options.find((o) => o.key === key);
                const live = state.step === "menu" || state.step === "confirm";
                return (
                  <button
                    key={key}
                    type="button"
                    disabled={!live}
                    onClick={() => press(key)}
                    className={cn(
                      "flex h-11 flex-col items-center justify-center rounded-lg bg-[#3a3630] text-[15px] font-bold text-white transition-colors",
                      live ? "active:bg-[#4d4842]" : "opacity-40",
                      option && "ring-1 ring-[#8fd0a0]",
                    )}
                  >
                    {key}
                    {option && (
                      <span className="text-[7.5px] font-medium uppercase tracking-wide text-[#8fd0a0]">
                        {option.label}
                      </span>
                    )}
                  </button>
                );
              })
            )}
          </div>

          <div className="mt-2 flex gap-1.5">
            <button
              type="button"
              onClick={() => press("3")}
              className="flex h-10 flex-1 items-center justify-center gap-1 rounded-lg bg-[#5a1f1f] text-[10.5px] font-bold uppercase tracking-wide text-white active:brightness-110"
            >
              <X className="size-3" />
              {t("common.close")}
            </button>
            <button
              type="button"
              onClick={() => (state.step === "done" || state.step === "exit" ? onOpenChange(false) : press("1"))}
              disabled={state.step === "dial" || state.step === "sending"}
              className="flex h-10 flex-1 items-center justify-center rounded-lg bg-[#e8e2d4] text-[10.5px] font-bold uppercase tracking-wide text-[#22201c] disabled:opacity-40"
            >
              {state.step === "done" || state.step === "exit" ? t("common.done") : t("common.continue")}
            </button>
          </div>
        </div>

        <p className="mx-auto mt-2 max-w-[290px] text-center text-[10px] font-medium leading-snug text-muted-foreground">
          {t("inv.ussdPlaceholder")}
        </p>

        {ussdSucceeded(state) && (
          <span className="sr-only">{t("inv.ussdSent", { po: state.poNo, supplier: state.supplierName })}</span>
        )}
      </DialogContent>
    </Dialog>
  );
}
