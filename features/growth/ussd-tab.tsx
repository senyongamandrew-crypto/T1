"use client";

/**
 * Module 4c — the feature-phone companion.
 *
 * Two channels, one bot: *284# for a handset with no data, WhatsApp for the
 * rider with a smartphone. The widget is a real simulator, not a screenshot —
 * every keypress runs the same reducer the gateway would run, and confirming a
 * delivery here writes the purchase order, the audit row and the outbox op.
 *
 * The cashier path is deliberately included: it is the cheapest way to show
 * that a staff handset never displays profit, even on a USSD menu.
 */

import * as React from "react";
import { toast } from "sonner";
import { Delete, MessageCircle, Phone, Send, Smartphone } from "lucide-react";
import { useI18n } from "@/lib/i18n/provider";
import { useSession } from "@/components/providers/session-provider";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  USSD_CODE,
  WHATSAPP_SAMPLES,
  dial,
  press,
  screenOf,
  whatsappReply,
  type UssdSession,
} from "@/lib/growth/ussd";
import { confirmDeliveryPin, GrowthError } from "@/lib/db/growth";
import type { GrowthData } from "./use-growth-data";

type Channel = "ussd" | "whatsapp";
type Bubble = { id: number; from: "user" | "bot"; lines: string[]; options?: { key: string; label: string }[] };

let bubbleId = 0;

export function UssdTab({ data }: { data: GrowthData }) {
  const { t } = useI18n();
  const [channel, setChannel] = React.useState<Channel>("ussd");

  return (
    <div className="space-y-3">
      <section className="hax-card p-3.5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="font-display text-[15px] font-bold leading-tight">{t("growth.ussdTitle")}</h2>
            <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">{t("growth.ussdHint")}</p>
          </div>
          <div className="flex shrink-0 flex-col items-end gap-1">
            <Badge variant="brand" size="lg" className="tabular">
              {USSD_CODE}
            </Badge>
            <span className="text-[9px] font-bold uppercase tracking-wide text-muted-foreground">
              {t("growth.ussdDemo")}
            </span>
          </div>
        </div>

        <div className="mt-3 grid grid-cols-2 gap-1 rounded-lg bg-muted p-1">
          <ChannelButton
            active={channel === "ussd"}
            onClick={() => setChannel("ussd")}
            icon={Phone}
            label={t("growth.ussdChannelUssd")}
          />
          <ChannelButton
            active={channel === "whatsapp"}
            onClick={() => setChannel("whatsapp")}
            icon={MessageCircle}
            label={t("growth.ussdChannelWhatsapp")}
          />
        </div>
      </section>

      {channel === "ussd" ? <UssdPhone data={data} /> : <WhatsAppChat data={data} />}

      <p className="px-1 text-[10.5px] leading-snug text-muted-foreground">
        {t("growth.ussdLimit")} {t("growth.ussdPinNote")}
      </p>
      <p className="px-1 text-[10px] leading-snug text-muted-foreground">{t("growth.ussdDemoHint")}</p>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* USSD                                                                       */
/* -------------------------------------------------------------------------- */

function UssdPhone({ data }: { data: GrowthData }) {
  const { t } = useI18n();
  const { branch, staff, role } = useSession();
  const [session, setSession] = React.useState<UssdSession>(() => dial());
  const [pin, setPin] = React.useState("");
  const [history, setHistory] = React.useState<string[]>([]);

  const screen = screenOf(data.ussd, session);
  const atPin = screen.input === "pin";
  const ended = screen.mode === "END";

  // A confirmed PIN is a real write: purchase order received + audit + outbox.
  const persistDelivery = React.useCallback(
    async (poNo: string | null, entered: string) => {
      if (!poNo || !branch || !staff) return;
      const order = data.ussd.orders.find((o) => o.po_no === poNo);
      const record = data.orders.find((o) => o.po_no === poNo);
      if (!order || !record) return;
      try {
        await confirmDeliveryPin({
          ctx: {
            business_id: data.business?.id ?? "",
            branch_id: branch.id,
            staff: { id: staff.id, full_name: staff.full_name },
            role,
          },
          order: record,
          pin: entered,
          expected_pin: order.pin,
          channel: "ussd",
        });
        toast.success(t("growth.ussdConfirmed"), { description: poNo });
      } catch (err) {
        // A wrong PIN is already written to the audit log by the mutation.
        toast.error(err instanceof GrowthError ? err.message : t("err.confirmDelivery"));
      }
    },
    [branch, staff, role, data.business?.id, data.ussd.orders, data.orders, t],
  );

  function key(k: string) {
    const next = press(data.ussd, session, k);
    setHistory((h) => [...h.slice(-3), `${session.path[session.path.length - 1] ?? "dial"}:${k}`]);
    setSession(next);
    setPin("");
    if (next.path[next.path.length - 1] === "pin_ok" && !session.received.includes(next.po_no ?? "")) {
      void persistDelivery(next.po_no, k);
    }
  }

  function submitPin() {
    if (pin.length !== 6) {
      toast.error(t("growth.ussdWrong"), { description: "6 digits" });
      return;
    }
    key(pin);
  }

  return (
    <div className="mx-auto w-full max-w-[340px]">
      {/* Handset shell */}
      <div className="rounded-[26px] border-4 border-foreground/80 bg-foreground/90 p-2 shadow-lg">
        <div className="flex items-center justify-between px-2 pb-1.5 pt-0.5 text-[9px] font-bold uppercase tracking-wide text-background/60">
          <span className="tabular">{USSD_CODE}</span>
          <span className="flex items-center gap-1">
            <span className="inline-block h-1.5 w-1.5 rounded-full bg-success" />
            {data.branchName}
          </span>
        </div>

        {/* Screen */}
        <div className="min-h-[168px] rounded-md bg-[#c9e3b8] px-2.5 py-2 font-mono text-[11.5px] font-semibold leading-[1.35] text-[#10210a] shadow-inner">
          {screen.lines.map((line, i) => (
            <p key={i} className={cn(!line && "h-2", i === 0 && "font-bold uppercase")}>
              {line}
            </p>
          ))}
          {atPin && (
            <p className="mt-1 tracking-[0.3em]">{"•".repeat(pin.length) || "_"}</p>
          )}
          <p className="mt-1 text-[9px] font-bold uppercase tracking-wide opacity-60">
            {ended ? t("growth.ussdEnd") : "CON"}
          </p>
        </div>

        {/* Pin entry / options */}
        {atPin ? (
          <div className="mt-2 px-0.5">
            <Keypad onKey={(k) => setPin((p) => (p + k).slice(0, 6))} onDelete={() => setPin((p) => p.slice(0, -1))} onOk={submitPin} okLabel="OK" />
          </div>
        ) : ended ? (
          <div className="mt-2 px-0.5">
            <Button
              className="h-11 w-full"
              onClick={() => {
                setSession(dial());
                setPin("");
              }}
            >
              {t("growth.ussdRedial")}
            </Button>
          </div>
        ) : (
          <div className="mt-2 space-y-1.5 px-0.5">
            {screen.options.map((o) => (
              <button
                key={o.key}
                type="button"
                onClick={() => key(o.key)}
                className="flex h-9 w-full items-center gap-2 rounded-md bg-background/95 px-2.5 text-left text-[12px] font-bold text-foreground transition active:scale-[0.99]"
              >
                <span className="flex size-5 shrink-0 items-center justify-center rounded bg-muted text-[10px] font-extrabold tabular">
                  {o.key}
                </span>
                <span className="truncate">{o.label}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* The gateway's view of the session — proof the keys really travelled. */}
      {history.length > 0 && (
        <div className="mt-2 flex items-center gap-1.5 overflow-x-auto no-scrollbar rounded-lg border bg-muted/40 px-2 py-1.5">
          <span className="shrink-0 text-[9px] font-bold uppercase tracking-wide text-muted-foreground">text</span>
          <code className="shrink-0 text-[10.5px] font-bold tabular">{session.path.join("/") || "dial"}</code>
        </div>
      )}
    </div>
  );
}

function Keypad({
  onKey,
  onDelete,
  onOk,
  okLabel,
}: {
  onKey: (k: string) => void;
  onDelete: () => void;
  onOk: () => void;
  okLabel: string;
}) {
  const { t } = useI18n();
  return (
    <div className="grid grid-cols-3 gap-1">
      {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((d) => (
        <button
          key={d}
          type="button"
          onClick={() => onKey(d)}
          className="h-10 rounded-md bg-background text-[15px] font-bold tabular text-foreground shadow-sm transition active:scale-95"
        >
          {d}
        </button>
      ))}
      <button
        type="button"
        onClick={onDelete}
        aria-label={t("common.delete")}
        className="flex h-10 items-center justify-center rounded-md bg-muted text-foreground shadow-sm transition active:scale-95"
      >
        <Delete className="size-4" />
      </button>
      <button
        type="button"
        onClick={() => onKey("0")}
        className="h-10 rounded-md bg-background text-[15px] font-bold tabular text-foreground shadow-sm transition active:scale-95"
      >
        0
      </button>
      <button
        type="button"
        onClick={onOk}
        className="h-10 rounded-md bg-brand text-[13px] font-extrabold uppercase text-brand-foreground shadow-sm transition active:scale-95"
      >
        {okLabel}
      </button>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* WhatsApp                                                                   */
/* -------------------------------------------------------------------------- */

function WhatsAppChat({ data }: { data: GrowthData }) {
  const { t } = useI18n();
  const { branch, staff, role } = useSession();
  /**
   * The bot speaks two menus — owner and staff. The newer roles read the same
   * staff menu a cashier does: a stock clerk can check stock, an auditor can see
   * what the shop owes, and neither can move money from WhatsApp.
   */
  const botRole = role === "owner" ? "owner" : role === "manager" ? "manager" : "cashier";
  const [text, setText] = React.useState("");
  const [bubbles, setBubbles] = React.useState<Bubble[]>(() => [
    {
      id: bubbleId++,
      from: "bot",
      lines: whatsappReply(data.ussd, "hi", botRole).lines,
      options: whatsappReply(data.ussd, "hi", botRole).options,
    },
  ]);
  const endRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    endRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [bubbles]);

  async function send(value: string) {
    const typed = value.trim();
    if (!typed) return;
    const reply = whatsappReply(data.ussd, typed, botRole);
    setBubbles((b) => [
      ...b,
      { id: bubbleId++, from: "user", lines: [typed] },
      { id: bubbleId++, from: "bot", lines: reply.lines, options: reply.options },
    ]);
    setText("");

    if (reply.received_po && branch && staff) {
      const order = data.ussd.orders.find((o) => o.po_no === reply.received_po);
      const record = data.orders.find((o) => o.po_no === reply.received_po);
      if (order && record) {
        try {
          await confirmDeliveryPin({
            ctx: {
              business_id: data.business?.id ?? "",
              branch_id: branch.id,
              staff: { id: staff.id, full_name: staff.full_name },
              role,
            },
            order: record,
            pin: typed.match(/\d{6}/)?.[0] ?? "",
            expected_pin: order.pin,
            channel: "whatsapp",
          });
          toast.success(t("growth.ussdConfirmed"), { description: order.po_no });
        } catch {
          toast.error(t("growth.ussdWrong"));
        }
      }
    }
  }

  return (
    <section className="hax-card overflow-hidden">
      <header className="flex items-center gap-2 border-b bg-[#075E54] px-3 py-2 text-white">
        <div className="flex size-8 items-center justify-center rounded-full bg-white/15">
          <Smartphone className="size-4" />
        </div>
        <div className="min-w-0">
          <p className="truncate text-[12.5px] font-bold leading-tight">{data.business?.name ?? "Hax"}</p>
          <p className="text-[9.5px] leading-tight text-white/70">{t("growth.whatsappBusiness")}</p>
        </div>
        <Badge variant="success" size="sm" className="ml-auto shrink-0">
          {t("common.online")}
        </Badge>
      </header>

      <div className="max-h-[330px] space-y-1.5 overflow-y-auto bg-[#ECE5DD] p-2.5 dark:bg-muted/40">
        {bubbles.map((b) => (
          <div key={b.id} className={cn("flex", b.from === "user" ? "justify-end" : "justify-start")}>
            <div
              className={cn(
                "max-w-[85%] rounded-lg px-2.5 py-1.5 text-[11.5px] font-medium leading-snug shadow-sm",
                b.from === "user"
                  ? "rounded-br-sm bg-[#DCF8C6] text-[#0b1f08]"
                  : "rounded-bl-sm bg-card text-foreground",
              )}
            >
              {b.lines.map((line, i) => (
                <p key={i} className={cn(!line && "h-1.5", line.startsWith("*") && "font-bold")}>
                  {renderInline(line)}
                </p>
              ))}
              {b.options && b.options.length > 0 && (
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {b.options.map((o) => (
                    <button
                      key={o.key}
                      type="button"
                      onClick={() => send(o.label)}
                      className="rounded-full border border-[#075E54]/30 bg-[#075E54]/10 px-2 py-1 text-[10px] font-bold text-[#075E54] dark:text-success"
                    >
                      {o.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        ))}
        <div ref={endRef} />
      </div>

      <div className="border-t bg-card p-2">
        <div className="mb-1.5 flex items-center gap-1 overflow-x-auto no-scrollbar">
          <span className="shrink-0 text-[9.5px] font-bold uppercase tracking-wide text-muted-foreground">
            {t("growth.ussdSamples")}
          </span>
          {WHATSAPP_SAMPLES.slice(0, 4).map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => send(s)}
              className="shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-semibold text-muted-foreground transition hover:text-foreground"
            >
              {s}
            </button>
          ))}
        </div>
        <form
          className="flex items-center gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            void send(text);
          }}
        >
          <Input
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={t("growth.ussdPlaceholder")}
            className="h-10 flex-1 text-[12px]"
            inputMode="text"
          />
          <Button type="submit" size="icon" className="size-10 shrink-0" aria-label={t("growth.ussdSend")}>
            <Send className="size-4" />
          </Button>
        </form>
      </div>
    </section>
  );
}

/** WhatsApp-style *bold* and _italic_, without dangerouslySetInnerHTML. */
function renderInline(line: string) {
  const parts = line.split(/(\*[^*]+\*|_[^_]+_)/g).filter(Boolean);
  return parts.map((part, i) => {
    if (part.startsWith("*") && part.endsWith("*") && part.length > 2) {
      return (
        <strong key={i} className="font-bold">
          {part.slice(1, -1)}
        </strong>
      );
    }
    if (part.startsWith("_") && part.endsWith("_") && part.length > 2) {
      return (
        <em key={i} className="italic opacity-80">
          {part.slice(1, -1)}
        </em>
      );
    }
    return <span key={i}>{part}</span>;
  });
}

function ChannelButton({
  active,
  onClick,
  icon: Icon,
  label,
}: {
  active: boolean;
  onClick: () => void;
  icon: React.ElementType;
  label: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        "inline-flex h-9 items-center justify-center gap-1.5 rounded-lg text-[12px] font-bold transition",
        active ? "bg-card text-foreground shadow-sm" : "text-muted-foreground",
      )}
    >
      <Icon className="size-3.5" />
      {label}
    </button>
  );
}
