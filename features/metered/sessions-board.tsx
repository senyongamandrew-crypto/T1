"use client";

/**
 * The live board for timed stations — PCs, consoles, charging bays.
 *
 * The clock is drawn from the row's timestamps on every tick
 * (`elapsedSeconds`), never from a counter kept in this component. That is the
 * whole point: the browser can close, the phone can lose power, the cashier can
 * navigate away, and the minute count when they come back is still the true one,
 * because it was never stored in a variable that could die with the tab. This
 * board only re-renders the arithmetic once a second.
 *
 * Two actions are money, so they are deliberate: **Pause** stops the meter
 * without freeing the station, and **Stop** freezes the price onto the row.
 * From there the session waits for a bill — the till attaches it to a cart line
 * at exactly the frozen figure, or a manager writes it off with a reason.
 */
import * as React from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { CircleStop, Clock, Loader2, Pause, Play, Plus, ReceiptText, Timer } from "lucide-react";
import { toast } from "sonner";
import { useSession } from "@/components/providers/session-provider";
import { useI18n } from "@/lib/i18n/provider";
import { ugx } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { EmptyState } from "@/components/shared/bits";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  MeteredError,
  abandonTimedSession,
  listMeteredServices,
  liveSessions,
  pauseTimedSession,
  resumeTimedSession,
  startTimedSession,
  stopTimedSession,
  stoppedSessions,
  type MeteredCtx,
} from "@/lib/db/metered";
import { SESSION_LIMITS, elapsedSeconds, formatElapsed, sessionCharge } from "@/lib/metered/session";
import type { MeteredService, TimedSession } from "@/types/domain";
import type { PosProduct } from "@/features/pos/use-pos-data";

/** A person at a machine, as the board renders it. */
type Row = {
  session: TimedSession;
  service: MeteredService | null;
};

const statusVariant: Record<TimedSession["status"], "success" | "warning" | "muted" | "outline"> = {
  RUNNING: "success",
  PAUSED: "warning",
  STOPPED_UNPAID: "outline",
  PAID: "muted",
};

const statusKey = (status: TimedSession["status"]) =>
  status === "RUNNING"
    ? ("metered.running" as const)
    : status === "PAUSED"
      ? ("metered.paused" as const)
      : status === "STOPPED_UNPAID"
        ? ("metered.stoppedUnpaid" as const)
        : ("metered.paid" as const);

export function SessionsBoard({
  products,
  onBill,
  compact = false,
}: {
  /** The till's catalogue, so a stopped session can become a cart line. */
  products?: PosProduct[];
  /** Present at the till: put the frozen charge in the cart. */
  onBill?: (session: TimedSession, service: MeteredService, product: PosProduct) => void;
  compact?: boolean;
}) {
  const { t } = useI18n();
  const { business, branch, staff, role, can } = useSession();
  const [now, setNow] = React.useState(() => new Date().toISOString());
  const [busy, setBusy] = React.useState<string | null>(null);
  const [station, setStation] = React.useState("");
  const [customer, setCustomer] = React.useState("");
  const [serviceId, setServiceId] = React.useState<string | null>(null);
  const [writing, setWriting] = React.useState<TimedSession | null>(null);
  const [writeNote, setWriteNote] = React.useState("");

  const ctx: MeteredCtx | null =
    business && branch && staff
      ? {
          business_id: business.id,
          branch_id: branch.id,
          staff: { id: staff.id, full_name: staff.full_name },
          role,
        }
      : null;

  // Every list, retired or not: a session stopped while its list was live must
  // still be billable after the manager retires that list.
  const services = useLiveQuery(
    async () => (branch?.id ? listMeteredServices(branch.id) : []),
    [branch?.id],
  );
  const live = useLiveQuery(
    async () => (branch?.id ? liveSessions(branch.id) : []),
    [branch?.id],
  );
  const waiting = useLiveQuery(
    async () => (branch?.id ? stoppedSessions(branch.id) : []),
    [branch?.id],
  );

  const minuteServices = React.useMemo(
    () => (services ?? []).filter((s) => s.billing_mode === "PER_MINUTE" && s.is_active),
    [services],
  );
  const byService = React.useMemo(
    () => new Map((services ?? []).map((s) => [s.id, s])),
    [services],
  );
  const productById = React.useMemo(
    () => new Map((products ?? []).map((p) => [p.id, p])),
    [products],
  );

  React.useEffect(() => {
    if (!minuteServices.some((s) => s.id === serviceId)) {
      setServiceId(minuteServices[0]?.id ?? null);
    }
  }, [minuteServices, serviceId]);

  // The tick exists only to redraw a clock that is computed from timestamps.
  // Stopping it can never lose a minute; starting it can never invent one.
  const liveCount = live?.length ?? 0;
  React.useEffect(() => {
    if (liveCount === 0) return;
    const id = window.setInterval(() => setNow(new Date().toISOString()), 1000);
    return () => window.clearInterval(id);
  }, [liveCount]);

  const liveRows: Row[] = (live ?? []).map((session) => ({
    session,
    service: byService.get(session.service_id) ?? null,
  }));
  const waitingRows: Row[] = (waiting ?? []).map((session) => ({
    session,
    service: byService.get(session.service_id) ?? null,
  }));

  const run = async (key: string, work: () => Promise<unknown>) => {
    setBusy(key);
    try {
      await work();
    } catch (error) {
      toast.error(error instanceof MeteredError ? error.message : "That did not go through.");
    } finally {
      setBusy(null);
    }
  };

  const start = () => {
    if (!ctx || !serviceId) return;
    run("start", async () => {
      const session = await startTimedSession({
        ctx,
        serviceId,
        stationName: station,
        customerName: customer,
      });
      toast.success(t("metered.started", { station: session.station_name }));
      setStation("");
      setCustomer("");
      setNow(new Date().toISOString());
    });
  };

  const bill = (row: Row) => {
    if (!onBill) return;
    const product = row.service ? productById.get(row.service.product_id) : undefined;
    if (!row.service || !product) {
      toast.error(t("metered.noTillProduct"));
      return;
    }
    onBill(row.session, row.service, product);
  };

  if (!branch) return null;

  return (
    <div className="space-y-3">
      {/* Start a station ---------------------------------------------------- */}
      {minuteServices.length > 0 ? (
        <div className="rounded-lg border p-3">
          <div className="flex flex-wrap items-end gap-2">
            <div className="min-w-[9rem] flex-1 space-y-1">
              <Label htmlFor="metered-station">{t("metered.station")}</Label>
              <Input
                id="metered-station"
                value={station}
                onChange={(event) => setStation(event.target.value)}
                maxLength={SESSION_LIMITS.maxStationLength}
                placeholder="PC 3"
              />
            </div>
            <div className="min-w-[9rem] flex-1 space-y-1">
              <Label htmlFor="metered-customer">{t("metered.customerOptional")}</Label>
              <Input
                id="metered-customer"
                value={customer}
                onChange={(event) => setCustomer(event.target.value)}
                maxLength={SESSION_LIMITS.maxNameLength}
                placeholder="—"
              />
            </div>
            <div className="min-w-[10rem] space-y-1">
              <Label>{t("metered.service")}</Label>
              <div className="flex flex-wrap gap-1">
                {minuteServices.map((row) => (
                  <button
                    key={row.id}
                    type="button"
                    onClick={() => setServiceId(row.id)}
                    className={cn(
                      "rounded border px-2 py-1 text-[11px] font-semibold",
                      row.id === serviceId
                        ? "border-brand bg-brand-soft text-brand-ink"
                        : "text-muted-foreground hover:border-foreground/40",
                    )}
                  >
                    {row.name} · {ugx(row.rate_per_minute_ugx)}/min
                  </button>
                ))}
              </div>
            </div>
            <Button
              onClick={start}
              disabled={!ctx || !serviceId || station.trim().length === 0 || busy === "start"}
            >
              {busy === "start" ? (
                <Loader2 className="size-3.5 animate-spin" aria-hidden />
              ) : (
                <Play className="size-3.5" aria-hidden />
              )}
              {t("metered.start")}
            </Button>
          </div>
        </div>
      ) : (
        <EmptyState
          title={t("metered.empty")}
          description={t("metered.emptyHint")}
          icon={Timer}
        />
      )}

      {/* Who is on a machine ------------------------------------------------ */}
      {liveRows.length > 0 ? (
        <div className="space-y-1.5">
          <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-wide text-muted-foreground">
            <Clock className="size-3.5" aria-hidden />
            {t("metered.liveCount", { count: liveRows.length })}
          </div>
          <ul className="divide-y rounded-lg border">
            {liveRows.map(({ session, service }) => {
              const seconds = elapsedSeconds(session, now);
              const charge = sessionCharge(session, now);
              return (
                <li key={session.id} className="flex flex-wrap items-center gap-2 p-2.5">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-[13px] font-bold leading-tight">
                        {session.station_name}
                      </span>
                      <Badge variant={statusVariant[session.status]}>{t(statusKey(session.status))}</Badge>
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10.5px] text-muted-foreground">
                      <span>{session.service_name}</span>
                      {session.customer_name ? <span>· {session.customer_name}</span> : null}
                      <span>· {ugx(session.rate_per_minute_ugx)}/min</span>
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="font-display text-[17px] font-bold leading-none tabular">
                      {formatElapsed(seconds)}
                    </div>
                    <div className="mt-0.5 text-[10.5px] text-muted-foreground tabular">
                      {t("metered.billableMin", { count: charge.minutes })} · {ugx(charge.chargeUgx)}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {session.status === "RUNNING" ? (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy === session.id}
                        onClick={() =>
                          run(session.id, async () => {
                            await pauseTimedSession({ ctx: ctx!, sessionId: session.id });
                            setNow(new Date().toISOString());
                          })
                        }
                      >
                        <Pause className="size-3" aria-hidden />
                        {t("metered.pause")}
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy === session.id}
                        onClick={() =>
                          run(session.id, async () => {
                            await resumeTimedSession({ ctx: ctx!, sessionId: session.id });
                            setNow(new Date().toISOString());
                          })
                        }
                      >
                        <Play className="size-3" aria-hidden />
                        {t("metered.resume")}
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={busy === session.id}
                      onClick={() =>
                        run(session.id, async () => {
                          const stopped = await stopTimedSession({ ctx: ctx!, sessionId: session.id });
                          setNow(new Date().toISOString());
                          toast.success(
                            t("metered.stopped", {
                              station: stopped.station_name,
                              amount: ugx(stopped.total_ugx),
                            }),
                          );
                        })
                      }
                    >
                      <CircleStop className="size-3" aria-hidden />
                      {t("metered.stop")}
                    </Button>
                  </div>
                  {service && service.is_active ? null : (
                    <p className="w-full text-[10.5px] text-muted-foreground">
                      {t("metered.priceSnapshot")}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}

      {/* Waiting for a bill -------------------------------------------------- */}
      {waitingRows.length > 0 ? (
        <div className="space-y-1.5">
          <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-wide text-muted-foreground">
            <ReceiptText className="size-3.5" aria-hidden />
            {t("metered.waitingCount", { count: waitingRows.length })}
          </div>
          <ul className="divide-y rounded-lg border">
            {waitingRows.map(({ session, service }) => (
              <li key={session.id} className="flex flex-wrap items-center gap-2 p-2.5">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-[13px] font-bold leading-tight">
                      {session.station_name}
                    </span>
                    <Badge variant="outline">{t("metered.stoppedUnpaid")}</Badge>
                  </div>
                  <div className="mt-0.5 text-[10.5px] text-muted-foreground">
                    {session.service_name}
                    {session.customer_name ? ` · ${session.customer_name}` : ""} ·{" "}
                    {t("metered.billableMin", {
                      count: sessionCharge(session, now).minutes,
                    })}
                  </div>
                </div>
                <span className="font-display text-[16px] font-bold tabular">
                  {ugx(session.total_ugx)}
                </span>
                <div className="flex shrink-0 items-center gap-1">
                  {onBill ? (
                    <Button size="sm" onClick={() => bill({ session, service })}>
                      <Plus className="size-3" aria-hidden />
                      {t("metered.stopAndCart")}
                    </Button>
                  ) : null}
                  {can("sale.void") ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setWriting(session);
                        setWriteNote("");
                      }}
                    >
                      {t("metered.writeOff")}
                    </Button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
          {!compact && !onBill ? (
            <p className="text-[10.5px] text-muted-foreground">{t("metered.billAtTill")}</p>
          ) : null}
        </div>
      ) : null}

      {/* Write-off ----------------------------------------------------------- */}
      <Dialog open={Boolean(writing)} onOpenChange={(open) => !open && setWriting(null)}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{t("metered.writeOff")}</DialogTitle>
            <DialogDescription>{t("metered.writeOffHint")}</DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="metered-writeoff">{t("metered.note")}</Label>
            <Input
              id="metered-writeoff"
              value={writeNote}
              onChange={(event) => setWriteNote(event.target.value)}
              maxLength={120}
              placeholder="Customer left / machine jammed"
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setWriting(null)}>
              {t("common.cancel")}
            </Button>
            <Button
              disabled={!ctx || writeNote.trim().length < 5 || busy === "writeoff"}
              onClick={() => {
                if (!ctx || !writing) return;
                run("writeoff", async () => {
                  await abandonTimedSession({
                    ctx,
                    sessionId: writing.id,
                    note: writeNote,
                  });
                  toast.success(t("metered.writtenOff", { station: writing.station_name }));
                  setWriting(null);
                });
              }}
            >
              {t("metered.writeOff")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
