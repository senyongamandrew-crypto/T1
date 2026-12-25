"use client";

/**
 * The pass — the screen on the kitchen wall.
 *
 * A cook is standing up, wearing gloves, with steam in front of the phone. So:
 * big cards, one action per card, and the only colour that matters is how long
 * the ticket has been waiting — neutral under 15 minutes, amber from 15, red from
 * 25. The clock is derived from `sent_at` on every tick, never from a counter
 * that a reload could lose.
 *
 * The three buttons are the three things a pass does: **Start**, **Ready**,
 * **Served**. A card never goes backwards, and a voided slip stays on the board in
 * red so the grill can see that the plate it is holding has been taken off the
 * bill.
 */
import * as React from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { ChefHat, Clock, Flame, Loader2, Printer, Utensils } from "lucide-react";
import { toast } from "sonner";
import { useSession } from "@/components/providers/session-provider";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/shared/bits";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { formatWait, nextSlipStatus, slipItemLine, waitBand } from "@/lib/orders/pass";
import {
  advanceSlip,
  activeStations,
  passBoard,
  PassError,
  type PassCtx,
} from "@/lib/db/order-slips";
import type { OrderSlip, OrderSlipItem } from "@/types/domain";

const bandStyle: Record<string, string> = {
  calm: "border-border bg-card",
  warm: "border-amber-400 bg-amber-50 dark:bg-amber-950/30",
  late: "border-red-500 bg-red-50 dark:bg-red-950/30",
  done: "border-emerald-500 bg-emerald-50 dark:bg-emerald-950/30",
};

const advanceLabel = (status: OrderSlip["status"]) => {
  const next = nextSlipStatus(status);
  return next === "PREPARING" ? "Start" : next === "READY" ? "Ready" : next === "SERVED" ? "Served" : "Done";
};

export function PassBoard({ stationFilter }: { stationFilter?: string | null }) {
  const { business, branch, staff, role } = useSession();
  const [now, setNow] = React.useState(() => new Date().toISOString());
  const [station, setStation] = React.useState<string | null>(stationFilter ?? null);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [printing, setPrinting] = React.useState<{ slip: OrderSlip; items: OrderSlipItem[] } | null>(null);

  const ctx: PassCtx | null =
    business && branch && staff
      ? { business_id: business.id, branch_id: branch.id, staff: { id: staff.id, full_name: staff.full_name }, role }
      : null;

  const stations = useLiveQuery(
    async () => (branch?.id ? activeStations(branch.id) : []),
    [branch?.id],
  );
  const board = useLiveQuery(
    async () => (branch?.id ? passBoard(branch.id, station) : []),
    [branch?.id, station],
  );

  // The tick only redraws arithmetic that comes from timestamps.
  const count = board?.length ?? 0;
  React.useEffect(() => {
    if (count === 0) return;
    const id = window.setInterval(() => setNow(new Date().toISOString()), 1000);
    return () => window.clearInterval(id);
  }, [count]);

  const act = async (slip: OrderSlip, to: "PREPARING" | "READY" | "SERVED") => {
    if (!ctx) return;
    setBusy(slip.id);
    try {
      await advanceSlip({ ctx, slipId: slip.id, to });
    } catch (error) {
      toast.error(error instanceof PassError ? error.message : "That did not go through.");
    } finally {
      setBusy(null);
    }
  };

  if (!branch) return null;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          onClick={() => setStation(null)}
          className={cn(
            "rounded-full px-3 py-1.5 text-[12px] font-semibold",
            station === null ? "bg-foreground text-background" : "bg-muted text-muted-foreground",
          )}
        >
          All stations
        </button>
        {(stations ?? []).map((row) => (
          <button
            key={row.id}
            onClick={() => setStation(row.id)}
            className={cn(
              "rounded-full px-3 py-1.5 text-[12px] font-semibold",
              station === row.id ? "bg-foreground text-background" : "bg-muted text-muted-foreground",
            )}
          >
            {row.name}
          </button>
        ))}
      </div>

      {(board ?? []).length === 0 ? (
        <section className="hax-card">
          <EmptyState
            icon={ChefHat}
            title="The pass is clear"
            description="Nothing is waiting. New items fired from a table land here with a timer on them."
          />
        </section>
      ) : (
        <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
          {(board ?? []).map(({ slip, items }) => {
            const band = waitBand(slip.sent_at, now, slip.status, slip.ready_at);
            const seconds = Math.max(
              0,
              Math.floor(
                (new Date(slip.ready_at ?? now).getTime() - new Date(slip.sent_at).getTime()) / 1000,
              ),
            );
            const next = nextSlipStatus(slip.status);
            return (
              <article key={slip.id} className={cn("rounded-xl border-2 p-3 shadow-sm", bandStyle[band])}>
                <header className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-[18px] font-black leading-none tracking-tight">#{slip.order_number}</div>
                    <div className="mt-0.5 text-[12px] font-semibold text-muted-foreground">
                      {slip.tab_code} · {slip.station_name}
                    </div>
                  </div>
                  <div className="text-right">
                    <span
                      className={cn(
                        "tabular inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[13px] font-bold",
                        band === "late"
                          ? "bg-red-600 text-white"
                          : band === "warm"
                            ? "bg-amber-500 text-black"
                            : band === "done"
                              ? "bg-emerald-600 text-white"
                              : "bg-muted text-foreground",
                      )}
                    >
                      <Clock className="size-3.5" />
                      {formatWait(seconds)}
                    </span>
                    <div className="mt-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                      {slip.status}
                    </div>
                  </div>
                </header>

                <ul className="mt-2.5 space-y-1.5">
                  {items.map((item) => (
                    <li key={item.id} className="text-[14px] font-semibold leading-tight">
                      <span className="mr-1 text-[16px] font-black">{item.qty}×</span>
                      {item.product_name}
                      {item.course === "STARTER" ? (
                        <span className="ml-1.5 rounded bg-muted px-1 text-[10px] font-bold uppercase">starter</span>
                      ) : item.course === "DRINK" ? (
                        <span className="ml-1.5 rounded bg-sky-100 px-1 text-[10px] font-bold uppercase text-sky-900 dark:bg-sky-950 dark:text-sky-100">
                          bar
                        </span>
                      ) : null}
                      {item.modifiers.length ? (
                        <div className="text-[11.5px] font-semibold text-red-700 dark:text-red-300">
                          {item.modifiers.join(" · ")}
                        </div>
                      ) : null}
                    </li>
                  ))}
                </ul>
                {slip.notes ? (
                  <p className="mt-2 rounded-md bg-amber-100 px-2 py-1 text-[11.5px] font-semibold text-amber-950 dark:bg-amber-900/50 dark:text-amber-50">
                    {slip.notes}
                  </p>
                ) : null}

                <div className="mt-2.5 flex items-center gap-1.5">
                  <Button
                    size="sm"
                    className="h-11 flex-1 text-[13px] font-bold"
                    disabled={busy === slip.id || !next}
                    onClick={() => next && act(slip, next)}
                  >
                    {busy === slip.id ? <Loader2 className="size-4 animate-spin" /> : null}
                    {advanceLabel(slip.status)}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-11 px-2.5"
                    aria-label="Print slip"
                    onClick={() => setPrinting({ slip, items })}
                  >
                    <Printer className="size-4" />
                  </Button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      <SlipSheet
        slip={printing?.slip ?? null}
        items={printing?.items ?? []}
        onClose={() => setPrinting(null)}
        businessName={business?.name ?? "Hax"}
      />
    </div>
  );
}

/** The thermal ticket for the pass window — 80 mm, black on white. */
export function SlipSheet({
  slip,
  items,
  onClose,
  businessName,
}: {
  slip: OrderSlip | null;
  items: OrderSlipItem[];
  onClose: () => void;
  businessName: string;
}) {
  const print = () => {
    const style = document.createElement("style");
    style.id = "slip-page";
    style.textContent = "@page { size: 80mm auto; margin: 0; }";
    document.head.appendChild(style);
    const cleanup = () => {
      style.remove();
      window.removeEventListener("afterprint", cleanup);
    };
    window.addEventListener("afterprint", cleanup);
    window.print();
  };

  return (
    <Dialog open={Boolean(slip)} onOpenChange={(open) => (open ? null : onClose())}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Utensils className="size-4" /> Kitchen slip
          </DialogTitle>
        </DialogHeader>
        {slip ? (
          <div className="receipt-print max-h-[52vh] overflow-y-auto rounded-lg border bg-white p-3 font-mono text-[11px] leading-[1.45] text-black">
            <div className="text-center text-[12.5px] font-bold uppercase">{businessName}</div>
            <div className="text-center text-[10px] uppercase tracking-wide">{slip.station_name}</div>
            <div className="my-1.5 border-t border-dashed border-black" />
            <div className="flex justify-between font-bold">
              <span>#{slip.order_number}</span>
              <span>{slip.tab_code}</span>
            </div>
            <div className="flex justify-between text-[9.5px]">
              <span>{new Date(slip.sent_at).toLocaleString()}</span>
              <span>{slip.sent_by_name}</span>
            </div>
            <div className="my-1.5 border-t border-dashed border-black" />
            {items.map((item) => (
              <div key={item.id} className="mb-1">
                <div className="flex justify-between font-bold">
                  <span className="pr-2">{item.product_name}</span>
                  <span>{item.qty}</span>
                </div>
                <div className="text-[9.5px] uppercase">{item.course}</div>
                {item.modifiers.length ? <div className="text-[10px] font-bold">» {item.modifiers.join(", ")}</div> : null}
                {item.void_reason ? <div className="text-[10px] font-bold">VOID: {item.void_reason}</div> : null}
              </div>
            ))}
            {slip.notes ? (
              <>
                <div className="my-1.5 border-t border-dashed border-black" />
                <div className="text-[10.5px] font-bold uppercase">Note: {slip.notes}</div>
              </>
            ) : null}
            <div className="my-1.5 border-t border-dashed border-black" />
            <div className="text-center text-[9px] uppercase">
              {slip.status === "VOIDED" ? "*** VOIDED ***" : slipItemLine(items[0] ?? { qty: 0, product_name: "", course: "MAIN", modifiers: [] })}
            </div>
          </div>
        ) : null}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Close
          </Button>
          <Button onClick={print} disabled={!slip}>
            <Printer className="size-4" /> Print
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** A tiny flame used by the operations tab list, so the icon set stays honest. */
export const PassIcon = Flame;
