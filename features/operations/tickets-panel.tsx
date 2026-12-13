"use client";

/**
 * The bench: jobs the shop is holding.
 *
 * Written for a phone held in one hand at a counter, so the intake form is five
 * short fields and the list is the work, not the metadata. Every failure is
 * translated and specific — "a phone number is what the reminder needs", not
 * "invalid input" — because the person reading it is about to hand a ticket to a
 * customer standing in front of them.
 */
import * as React from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { ArrowRight, Ban, ClipboardList, Plus, Wrench } from "lucide-react";
import { toast } from "sonner";
import { useSession } from "@/components/providers/session-provider";
import { useI18n } from "@/lib/i18n/provider";
import { useFormat } from "@/lib/i18n/format";
import { ugx } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { EmptyState } from "@/components/shared/bits";
import { PlatformLockedError } from "@/lib/platform/state";
import { ServiceError, advanceTicket, closedTickets, createTicket, openTickets, type TicketCtx } from "@/lib/db/services";
import type { ServiceTicket, TicketStage } from "@/types/domain";
import type { TranslationKey } from "@/lib/i18n";

/** The happy path a shop actually walks; `waiting_parts` is offered separately. */
const NEXT_STAGE: Partial<Record<TicketStage, TicketStage>> = {
  queued: "in_progress",
  in_progress: "ready",
  waiting_parts: "ready",
  ready: "collected",
};

const STAGE_TONE: Record<TicketStage, "default" | "success" | "warning" | "danger"> = {
  queued: "default",
  in_progress: "warning",
  waiting_parts: "warning",
  ready: "success",
  collected: "success",
  cancelled: "danger",
};

/** Stage → its label key, spelled out so the translator sees every string. */
export const STAGE_KEY: Record<TicketStage, TranslationKey> = {
  queued: "ticket.stage.queued",
  in_progress: "ticket.stage.in_progress",
  waiting_parts: "ticket.stage.waiting_parts",
  ready: "ticket.stage.ready",
  collected: "ticket.stage.collected",
  cancelled: "ticket.stage.cancelled",
};

const blank = {
  customer_name: "",
  customer_phone: "",
  service_name: "",
  item_description: "",
  assigned_to: "",
  estimated_total: "",
  deposit_paid: "",
};

export function TicketsPanel() {
  const { t } = useI18n();
  const fmt = useFormat();
  const { business, branch, staff, role, can } = useSession();
  const [open, setOpen] = React.useState(false);
  const [form, setForm] = React.useState(blank);
  const [busy, setBusy] = React.useState(false);

  const ctx: TicketCtx | null =
    business && branch && staff
      ? { business_id: business.id, branch_id: branch.id, staff: { id: staff.id, full_name: staff.full_name }, role }
      : null;

  const bench = useLiveQuery(
    () => (branch ? openTickets(branch.id) : Promise.resolve([])),
    [branch?.id],
  );
  const done = useLiveQuery(
    () => (branch ? closedTickets(branch.id, 8) : Promise.resolve([])),
    [branch?.id],
  );

  const set = (key: keyof typeof blank) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setForm((f) => ({ ...f, [key]: e.target.value }));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!ctx) return;
    setBusy(true);
    try {
      const ticket = await createTicket({
        ctx,
        draft: {
          customer_name: form.customer_name,
          customer_phone: form.customer_phone,
          service_name: form.service_name,
          item_description: form.item_description,
          assigned_to: form.assigned_to,
          estimated_total: Number(form.estimated_total || 0),
          deposit_paid: Number(form.deposit_paid || 0),
        },
      });
      toast.success(t("ticket.saved"), { description: `${ticket.ticket_no} · ${ticket.service_name}` });
      setForm(blank);
      setOpen(false);
    } catch (err) {
      toast.error(t("ticket.error.generic"), { description: messageFor(err, t) });
    } finally {
      setBusy(false);
    }
  }

  async function advance(ticket: ServiceTicket, stage: TicketStage) {
    if (!ctx) return;
    setBusy(true);
    try {
      await advanceTicket({ ctx, ticket, stage, actor: staff as never });
      toast.success(t("ticket.updated"), { description: `${ticket.ticket_no} · ${t(STAGE_KEY[stage])}` });
    } catch (err) {
      toast.error(t("ticket.error.generic"), { description: messageFor(err, t) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="hax-card overflow-hidden">
      <header className="flex items-center justify-between gap-2 border-b px-3.5 py-2.5">
        <h2 className="flex items-center gap-2 font-display text-[13px] font-bold">
          <ClipboardList className="size-4 text-muted-foreground" />
          {t("ticket.title")}
        </h2>
        {can("sale.create") ? (
          <Button size="sm" variant={open ? "ghost" : "default"} onClick={() => setOpen((v) => !v)}>
            {open ? t("common.cancel") : <><Plus className="size-3.5" /> {t("ticket.new")}</>}
          </Button>
        ) : null}
      </header>

      {open ? (
        <form onSubmit={submit} className="space-y-2.5 border-b bg-muted/30 p-3.5">
          <div className="grid gap-2.5 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="tk-name">{t("ticket.customer")}</Label>
              <Input id="tk-name" value={form.customer_name} onChange={set("customer_name")} autoComplete="off" />
            </div>
            <div className="space-y-1">
              <Label htmlFor="tk-phone">{t("ticket.phone")}</Label>
              <Input id="tk-phone" value={form.customer_phone} onChange={set("customer_phone")} inputMode="tel" placeholder="0772…" />
              <p className="text-[10.5px] text-muted-foreground">{t("ticket.phoneHint")}</p>
            </div>
          </div>
          <div className="space-y-1">
            <Label htmlFor="tk-service">{t("ticket.service")}</Label>
            <Input id="tk-service" value={form.service_name} onChange={set("service_name")} placeholder={t("ticket.serviceHint")} />
          </div>
          <div className="grid gap-2.5 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="tk-item">{t("ticket.item")}</Label>
              <Input id="tk-item" value={form.item_description} onChange={set("item_description")} placeholder={t("ticket.itemHint")} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="tk-tech">{t("ticket.technician")}</Label>
              <Input id="tk-tech" value={form.assigned_to} onChange={set("assigned_to")} />
            </div>
          </div>
          <div className="grid gap-2.5 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="tk-est">{t("ticket.estimate")}</Label>
              <Input id="tk-est" value={form.estimated_total} onChange={set("estimated_total")} inputMode="numeric" placeholder="0" />
            </div>
            <div className="space-y-1">
              <Label htmlFor="tk-dep">{t("ticket.deposit")}</Label>
              <Input id="tk-dep" value={form.deposit_paid} onChange={set("deposit_paid")} inputMode="numeric" placeholder="0" />
            </div>
          </div>
          <Button type="submit" className="w-full" disabled={busy}>
            {busy ? t("ticket.saving") : t("ticket.save")}
          </Button>
        </form>
      ) : null}

      {bench === undefined ? (
        <div className="p-3.5 text-[12px] text-muted-foreground">{t("common.loading")}</div>
      ) : bench.length === 0 ? (
        <EmptyState
          icon={Wrench}
          title={t("ticket.empty")}
          description={t("ticket.emptyHint")}
        />
      ) : (
        <ul className="divide-y">
          {bench.map((ticket) => {
            const next = NEXT_STAGE[ticket.stage];
            return (
              <li key={ticket.id} className="space-y-1.5 px-3.5 py-2.5">
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="font-mono text-[11px] font-bold text-muted-foreground">{ticket.ticket_no}</span>
                      <Badge variant={STAGE_TONE[ticket.stage]}>{t(STAGE_KEY[ticket.stage])}</Badge>
                    </div>
                    <div className="truncate text-[13px] font-semibold">{ticket.service_name}</div>
                    <div className="truncate text-[11px] text-muted-foreground">
                      {ticket.customer_name}
                      {ticket.item_description ? ` · ${ticket.item_description}` : ""}
                      {ticket.assigned_to ? ` · ${ticket.assigned_to}` : ""}
                    </div>
                  </div>
                  <div className="shrink-0 text-right">
                    <div className="text-[12px] font-bold">{ugx(ticket.estimated_total)}</div>
                    <div className="text-[10px] text-muted-foreground">{fmt.ago(ticket.opened_at)}</div>
                  </div>
                </div>
                {can("sale.create") ? (
                  <div className="flex flex-wrap gap-1.5">
                    {next ? (
                      <Button size="sm" variant="outline" disabled={busy} onClick={() => advance(ticket, next)}>
                        <ArrowRight className="size-3.5" /> {t(STAGE_KEY[next])}
                      </Button>
                    ) : null}
                    {ticket.stage === "in_progress" ? (
                      <Button size="sm" variant="ghost" disabled={busy} onClick={() => advance(ticket, "waiting_parts")}>
                        {t("ticket.stage.waiting_parts")}
                      </Button>
                    ) : null}
                    <Button
                      size="sm"
                      variant="ghost"
                      className="text-destructive"
                      disabled={busy}
                      onClick={() => advance(ticket, "cancelled")}
                    >
                      <Ban className="size-3.5" /> {t("ticket.cancelTicket")}
                    </Button>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}

      {done && done.length > 0 ? (
        <div className="border-t bg-muted/20 px-3.5 py-2.5">
          <div className="hax-eyebrow mb-1.5">{t("ticket.recent")}</div>
          <ul className="space-y-1">
            {done.map((ticket) => (
              <li key={ticket.id} className="flex items-center gap-2 text-[11px] text-muted-foreground">
                <span className="font-mono font-bold">{ticket.ticket_no}</span>
                <span className="truncate">{ticket.service_name}</span>
                <Badge variant={STAGE_TONE[ticket.stage]} className={cn("ml-auto shrink-0")}>
                  {t(STAGE_KEY[ticket.stage])}
                </Badge>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

/** Turn a thrown error into a sentence the person at the counter can act on. */
function messageFor(err: unknown, t: (key: TranslationKey) => string): string {
  if (err instanceof ServiceError) return t(err.message as TranslationKey);
  if (err instanceof PlatformLockedError) {
    return t(err.code === "maintenance" ? "platform.toastMaintenance" : "platform.toastLocked");
  }
  return err instanceof Error ? err.message : "";
}
