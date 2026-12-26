"use client";

/**
 * Tables — the waiter's screen, and the only place a slip is fired from.
 *
 * The shape of a service is: open a table, ring things onto it, **fire** what is
 * new, and later let the manager close it. The panel deliberately shows the
 * difference between what the table ordered and what the kitchen has seen, in
 * numbers, on every line — because "2 sent, 1 not sent" is the sentence that stops
 * a plate arriving twice.
 *
 * Firing is the feature: the button says how many items are still unsent, and the
 * engine sends only those. A fired line cannot be deleted; it is voided with a
 * reason and a manager's PIN, and the station gets a VOIDED slip.
 */
import * as React from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { ChefHat, Flame, Loader2, Plus, Send, Trash2, Users } from "lucide-react";
import { toast } from "sonner";
import { useSession } from "@/components/providers/session-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { NumericInput } from "@/components/ui/numeric-input";
import { EmptyState } from "@/components/shared/bits";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ManagerOverrideDialog } from "@/components/rbac/manager-override-dialog";
import { getDb } from "@/lib/db";
import { ugx } from "@/lib/format";
import { cn } from "@/lib/utils";
import {
  ORDER_COURSES,
  type OrderCourse,
  type OrderSlip,
  type OrderSlipItem,
  type Product,
  type TableTab,
  type TableTabLine,
} from "@/types/domain";
import { liveQty, pendingQty, tabTotal } from "@/lib/orders/pass";
import {
  activeStations,
  addTabLine,
  fireTab,
  openTab,
  openTabs,
  PassError,
  removeTabLine,
  tabLines,
  voidTabLine,
  type PassCtx,
} from "@/lib/db/order-slips";
import type { Approval } from "@/lib/db/staff";
import { SlipSheet } from "./pass-board";

type TabWithLines = { tab: TableTab; lines: TableTabLine[] };

export function TabsPanel() {
  const { business, branch, staff, role, can } = useSession();
  const [selected, setSelected] = React.useState<string | null>(null);
  const [opening, setOpening] = React.useState(false);
  const [code, setCode] = React.useState("");
  const [seats, setSeats] = React.useState("4");
  const [busy, setBusy] = React.useState<string | null>(null);
  const [printing, setPrinting] = React.useState<{ slip: OrderSlip; items: OrderSlipItem[] } | null>(null);

  const ctx: PassCtx | null =
    business && branch && staff
      ? { business_id: business.id, branch_id: branch.id, staff: { id: staff.id, full_name: staff.full_name }, role }
      : null;

  const tabs = useLiveQuery(async (): Promise<TabWithLines[]> => {
    if (!branch?.id) return [];
    const open = await openTabs(branch.id);
    return Promise.all(open.map(async (tab) => ({ tab, lines: await tabLines(tab.id) })));
  }, [branch?.id]);

  const stations = useLiveQuery(async () => (branch?.id ? activeStations(branch.id) : []), [branch?.id]);
  const products = useLiveQuery(async (): Promise<Product[]> => {
    if (!business?.id) return [];
    const rows = await getDb().products.where("business_id").equals(business.id).toArray();
    return rows.filter((row) => row.is_active && !row.deleted_at).sort((a, b) => a.name.localeCompare(b.name));
  }, [business?.id]);

  const current = (tabs ?? []).find((row) => row.tab.id === selected) ?? (tabs ?? [])[0] ?? null;
  const total = current ? tabTotal(current.lines) : 0;
  const unsent = current ? current.lines.reduce((sum, line) => sum + pendingQty(line), 0) : 0;

  const run = async (key: string, work: () => Promise<unknown>) => {
    setBusy(key);
    try {
      await work();
    } catch (error) {
      toast.error(error instanceof PassError ? error.message : "That did not go through.");
    } finally {
      setBusy(null);
    }
  };

  const open = () =>
    run("open", async () => {
      if (!ctx) return;
      const tab = await openTab({ ctx, code, seats: Number(seats || 2) });
      toast.success(`${tab.code} is open`);
      setCode("");
      setOpening(false);
      setSelected(tab.id);
    });

  if (!branch) return null;

  return (
    <div className="space-y-3">
      <section className="hax-card space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-[13px] font-semibold">
            <Users className="size-4" /> Open tables
          </h3>
          <Button size="sm" variant="outline" onClick={() => setOpening(true)} disabled={!can("sale.create")}>
            <Plus className="size-3.5" /> Open a table
          </Button>
        </div>
        {(tabs ?? []).length === 0 ? (
          <p className="rounded-lg border border-dashed px-3 py-5 text-center text-[11.5px] text-muted-foreground">
            No table is open. Open one, ring the order, then fire it to the kitchen.
          </p>
        ) : (
          <div className="flex gap-1.5 overflow-x-auto pb-1">
            {(tabs ?? []).map(({ tab, lines }) => {
              const due = lines.reduce((sum, line) => sum + pendingQty(line), 0);
              return (
                <button
                  key={tab.id}
                  onClick={() => setSelected(tab.id)}
                  className={cn(
                    "min-w-[112px] shrink-0 rounded-lg border p-2 text-left",
                    current?.tab.id === tab.id ? "border-brand bg-brand/10" : "bg-card",
                  )}
                >
                  <div className="text-[13px] font-bold">{tab.code}</div>
                  <div className="tabular text-[11px] text-muted-foreground">{ugx(tabTotal(lines))}</div>
                  {due > 0 ? (
                    <div className="mt-0.5 text-[10px] font-bold uppercase text-warning">{due} unsent</div>
                  ) : (
                    <div className="mt-0.5 text-[10px] uppercase text-muted-foreground">all sent</div>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </section>

      {current ? (
        <section className="hax-card space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-[13px] font-semibold">{current.tab.code}</h3>
              <p className="text-[11px] text-muted-foreground">
                {current.tab.seats} seats · opened {new Date(current.tab.opened_at).toLocaleTimeString()} by{" "}
                {current.tab.opened_by_name}
              </p>
            </div>
            <div className="flex items-center gap-1.5">
              <Button
                size="sm"
                disabled={busy === "fire" || unsent === 0 || !can("sale.create")}
                onClick={() =>
                  run("fire", async () => {
                    if (!ctx) return;
                    const result = await fireTab({ ctx, tabId: current.tab.id });
                    toast.success(
                      `${result.fired_items} item${result.fired_items === 1 ? "" : "s"} fired to ${result.slips
                        .map((slip) => slip.station_name)
                        .join(", ")}`,
                    );
                  })
                }
              >
                {busy === "fire" ? <Loader2 className="size-3.5 animate-spin" /> : <Flame className="size-3.5" />}
                Fire new items{unsent > 0 ? ` (${unsent})` : ""}
              </Button>
            </div>
          </div>

          <AddLine
            tabId={current.tab.id}
            ctx={ctx}
            products={products ?? []}
            stations={stations ?? []}
          />

          <div className="divide-y rounded-lg border">
            {current.lines.length === 0 ? (
              <p className="px-3 py-4 text-center text-[11.5px] text-muted-foreground">Nothing on the table yet.</p>
            ) : (
              current.lines.map((line) => (
                <LineRow
                  key={line.id}
                  line={line}
                  ctx={ctx}
                  onVoided={(slip, items) => (slip ? setPrinting({ slip, items }) : setPrinting(null))}
                />
              ))
            )}
          </div>

          <div className="flex items-center justify-between text-[13px] font-semibold">
            <span>{current.lines.length} lines</span>
            <span className="tabular">{ugx(total)}</span>
          </div>
        </section>
      ) : null}

      <Dialog open={opening} onOpenChange={setOpening}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Open a table</DialogTitle>
            <DialogDescription>“Table 4”, “Bar 2”, “Takeaway 17”.</DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="tab-code">Table</Label>
            <Input id="tab-code" value={code} onChange={(event) => setCode(event.target.value)} placeholder="Table 4" />
            <Label htmlFor="tab-seats">Seats</Label>
            <NumericInput
              id="tab-seats"
              value={seats === "" ? null : Number(seats)}
              min={1}
              max={40}
              emptyFallback={1}
              onValueChange={(next) => setSeats(next == null ? "" : String(next))}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpening(false)}>
              Cancel
            </Button>
            <Button onClick={open} disabled={busy === "open" || code.trim().length < 2}>
              {busy === "open" ? <Loader2 className="size-4 animate-spin" /> : <Plus className="size-4" />}
              Open
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <SlipSheet
        slip={printing?.slip ?? null}
        items={printing?.items ?? []}
        onClose={() => setPrinting(null)}
        businessName={business?.name ?? "Hax"}
      />
    </div>
  );
}

function AddLine({
  tabId,
  ctx,
  products,
  stations,
}: {
  tabId: string;
  ctx: PassCtx | null;
  products: Product[];
  stations: { id: string; name: string }[];
}) {
  const [productId, setProductId] = React.useState("");
  const [qty, setQty] = React.useState("1");
  const [course, setCourse] = React.useState<OrderCourse>("MAIN");
  const [stationId, setStationId] = React.useState("");
  const [mods, setMods] = React.useState("");
  const [busy, setBusy] = React.useState(false);

  const add = async () => {
    if (!ctx || !productId) return;
    setBusy(true);
    try {
      await addTabLine({
        ctx,
        tabId,
        productId,
        qty: Number(qty || 1),
        course,
        stationId: stationId || undefined,
        modifiers: mods
          .split(",")
          .map((mod) => mod.trim())
          .filter(Boolean),
      });
      setMods("");
      setQty("1");
    } catch (error) {
      toast.error(error instanceof PassError ? error.message : "That did not go through.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid gap-1.5 rounded-lg border bg-muted/30 p-2 sm:grid-cols-[minmax(0,2fr)_72px_110px_120px_minmax(0,1fr)_auto]">
      <select
        value={productId}
        onChange={(event) => setProductId(event.target.value)}
        className="h-9 rounded-md border bg-background px-2 text-[12.5px]"
        aria-label="Product"
      >
        <option value="">Choose an item…</option>
        {products.map((product) => (
          <option key={product.id} value={product.id}>
            {product.name} · {ugx(product.sell_price)}
          </option>
        ))}
      </select>
      <NumericInput
        value={qty === "" ? null : Number(qty)}
        min={1}
        max={99}
        emptyFallback={1}
        onValueChange={(next) => setQty(next == null ? "" : String(next))}
        aria-label="Quantity"
        className="h-9"
      />
      <select
        value={course}
        onChange={(event) => setCourse(event.target.value as OrderCourse)}
        className="h-9 rounded-md border bg-background px-2 text-[12.5px]"
        aria-label="Course"
      >
        {ORDER_COURSES.map((value) => (
          <option key={value} value={value}>
            {value === "STARTER" ? "Starter" : value === "DRINK" ? "Drink" : "Main"}
          </option>
        ))}
      </select>
      <select
        value={stationId}
        onChange={(event) => setStationId(event.target.value)}
        className="h-9 rounded-md border bg-background px-2 text-[12.5px]"
        aria-label="Station"
      >
        <option value="">Auto station</option>
        {stations.map((station) => (
          <option key={station.id} value={station.id}>
            {station.name}
          </option>
        ))}
      </select>
      <Input
        value={mods}
        onChange={(event) => setMods(event.target.value)}
        placeholder="no onions, well done"
        aria-label="Kitchen notes"
        className="h-9"
      />
      <Button size="sm" className="h-9" onClick={add} disabled={busy || !productId}>
        {busy ? <Loader2 className="size-4 animate-spin" /> : <Plus className="size-4" />}
      </Button>
    </div>
  );
}

function LineRow({
  line,
  ctx,
  onVoided,
}: {
  line: TableTabLine;
  ctx: PassCtx | null;
  onVoided: (slip: OrderSlip | null, items: OrderSlipItem[]) => void;
}) {
  const [voiding, setVoiding] = React.useState(false);
  const [reason, setReason] = React.useState("");
  const [pin, setPin] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const pending = pendingQty(line);
  const fired = Math.max(0, line.sent_qty - line.void_qty);

  const doVoid = async (approval: Approval | null) => {
    if (!ctx) return;
    setBusy(true);
    try {
      const slip = await voidTabLine({ ctx, lineId: line.id, reason, approval });
      toast.success(slip ? `VOID slip #${slip.order_number} sent to ${slip.station_name}` : "Item voided");
      setVoiding(false);
      setReason("");
      onVoided(slip, []);
    } catch (error) {
      toast.error(error instanceof PassError ? error.message : "That did not go through.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-2 px-3 py-2">
      <div className="min-w-0 flex-1">
        <div className="text-[12.5px] font-semibold">
          {liveQty(line)} × {line.product_name}
        </div>
        <div className="text-[10.5px] text-muted-foreground">
          {line.course} · {ugx(line.unit_price)}
          {line.modifiers.length ? ` · ${line.modifiers.join(", ")}` : ""}
          {line.station_id ? "" : " · auto"}
        </div>
      </div>
      <Badge variant={pending > 0 ? "warning" : "muted"}>
        {pending > 0 ? `${pending} unsent` : `${fired} fired`}
      </Badge>
      <div className="tabular text-[12px] font-semibold">{ugx(liveQty(line) * line.unit_price)}</div>
      {pending === line.qty ? (
        <Button
          size="sm"
          variant="ghost"
          className="h-8 px-2 text-muted-foreground"
          aria-label="Remove line"
          disabled={!ctx}
          onClick={async () => {
            if (!ctx) return;
            try {
              await removeTabLine({ ctx, lineId: line.id });
            } catch (error) {
              toast.error(error instanceof PassError ? error.message : "That did not go through.");
            }
          }}
        >
          <Trash2 className="size-3.5" />
        </Button>
      ) : (
        <Button size="sm" variant="outline" className="h-8 px-2" onClick={() => setVoiding(true)}>
          Void
        </Button>
      )}

      <Dialog open={voiding} onOpenChange={setVoiding}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Void a fired item</DialogTitle>
            <DialogDescription>
              The kitchen already has this. The station is told, and the reason is kept on the slip.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor={`void-${line.id}`}>Reason</Label>
            <Input
              id={`void-${line.id}`}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder="sent by mistake, customer left"
            />
            <p className="text-[11px] text-muted-foreground">{fired} of this item are with the station.</p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setVoiding(false)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={busy || reason.trim().length < 5}
              onClick={() => setPin(true)}
            >
              Void with a manager
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ManagerOverrideDialog
        open={pin}
        onOpenChange={setPin}
        permission="sale.void"
        title="Void a fired item"
        detail={`${line.product_name} · ${reason}`}
        reason={reason}
        onApproved={(approval) => doVoid(approval)}
      />
    </div>
  );
}

/** Kept exported so the operations screen can show the pass icon without a new file. */
export const TabsIcon = ChefHat;
export const FireIcon = Send;
