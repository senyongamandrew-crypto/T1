"use client";

/**
 * Pumps and the tank — the shift sign-off screen.
 *
 * There is a numeric keypad because the attendant is standing at a pump with a
 * phone in one hand, and a drop of fuel on the other. The opening meter is filled
 * in from the last closing reading and is read-only; changing it opens a manager's
 * PIN, because it moves the line between two people's takings.
 *
 * The variance badge is the whole screen in one colour: green even, amber over,
 * red short. The dipstick sits beside the tank's own arithmetic, and the two are
 * never allowed to be the same number by accident.
 */
import * as React from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { Droplet, Fuel, Gauge, Loader2, Lock, Ruler, Save } from "lucide-react";
import { toast } from "sonner";
import { useSession } from "@/components/providers/session-provider";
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
import { ManagerOverrideDialog } from "@/components/rbac/manager-override-dialog";
import { ugx } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { Approval } from "@/lib/db/staff";
import {
  PumpError,
  listTanks,
  nozzleViews,
  recordDipstick,
  savePumpReading,
  shiftReadings,
  type NozzleView,
  type PumpCtx,
} from "@/lib/db/pumps";
import {
  cashBand,
  dipstickBand,
  expectedCash,
  formatMeter,
  isLow,
  litresSold,
  readingProblem,
  varianceUgx,
} from "@/lib/pumps/meter";

const bandClass: Record<string, string> = {
  green: "bg-emerald-600 text-white",
  amber: "bg-amber-500 text-black",
  red: "bg-red-600 text-white",
};

export function PumpScreen() {
  const { business, branch, staff, role, can } = useSession();
  const [activeNozzle, setActiveNozzle] = React.useState<string | null>(null);
  const [dipTank, setDipTank] = React.useState<string | null>(null);

  const ctx: PumpCtx | null =
    business && branch && staff
      ? { business_id: business.id, branch_id: branch.id, staff: { id: staff.id, full_name: staff.full_name }, role }
      : null;

  const views = useLiveQuery(async () => (branch?.id ? nozzleViews(branch.id) : []), [branch?.id]);
  const tanks = useLiveQuery(async () => (branch?.id ? listTanks(branch.id) : []), [branch?.id]);
  const log = useLiveQuery(async () => (branch?.id ? shiftReadings(branch.id, 12) : []), [branch?.id]);

  const active = (views ?? []).find((view) => view.nozzle.id === activeNozzle) ?? null;

  if (!branch) return null;

  if ((views ?? []).length === 0 && (tanks ?? []).length === 0) {
    return (
      <section className="hax-card">
        <EmptyState
          icon={Fuel}
          title="No tanks or nozzles yet"
          description="Add a tank with its capacity and its litre price, then the nozzles standing on it. Each shift opens on the last closing meter."
        />
      </section>
    );
  }

  return (
    <div className="space-y-3">
      <section className="hax-card space-y-2">
        <h3 className="flex items-center gap-2 text-[13px] font-semibold">
          <Droplet className="size-4" /> Tanks on the ground
        </h3>
        <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {(tanks ?? []).map((tank) => {
            const low = isLow(tank.current_litres, tank.low_level_alert_litres);
            const drain =
              tank.dipstick_last_reading === null
                ? null
                : dipstickBand(
                    tank.dipstick_last_reading - tank.current_litres,
                    Math.max(1, tank.capacity_litres - tank.current_litres),
                  );
            return (
              <div key={tank.id} className="rounded-lg border p-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-[12.5px] font-bold">{tank.name}</div>
                    <div className="text-[10.5px] text-muted-foreground">{tank.product_name}</div>
                  </div>
                  {low ? <Badge variant="danger">Low</Badge> : <Badge variant="muted">OK</Badge>}
                </div>
                <div className="tabular mt-1.5 text-[15px] font-black">{tank.current_litres.toFixed(2)} L</div>
                <div className="text-[10.5px] text-muted-foreground">
                  of {tank.capacity_litres.toLocaleString()} L · alert at {tank.low_level_alert_litres.toLocaleString()} L
                </div>
                <div className="mt-1.5 flex items-center justify-between gap-2">
                  <span className="text-[10.5px] text-muted-foreground">
                    {tank.dipstick_last_reading === null
                      ? "No dipstick yet"
                      : `Stick ${tank.dipstick_last_reading.toFixed(2)} L (${tank.dipstick_at ? new Date(tank.dipstick_at).toLocaleDateString() : "—"})`}
                  </span>
                  {drain ? <span className={cn("rounded px-1.5 py-0.5 text-[10px] font-bold", bandClass[drain])}>{drain}</span> : null}
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  className="mt-1.5 h-8 w-full"
                  disabled={!can("stock.adjust")}
                  onClick={() => setDipTank(tank.id)}
                >
                  <Ruler className="size-3.5" /> Record dipstick
                </Button>
              </div>
            );
          })}
        </div>
      </section>

      <section className="hax-card space-y-2">
        <h3 className="flex items-center gap-2 text-[13px] font-semibold">
          <Gauge className="size-4" /> Nozzles
        </h3>
        <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {(views ?? []).map((view) => (
            <button
              key={view.nozzle.id}
              onClick={() => setActiveNozzle(view.nozzle.id)}
              className="rounded-lg border p-2.5 text-left hover:border-brand"
            >
              <div className="flex items-center justify-between">
                <span className="text-[13px] font-bold">{view.nozzle.nozzle_code}</span>
                <span className="tabular text-[11px] text-muted-foreground">{formatMeter(view.opening_meter)}</span>
              </div>
              <div className="text-[10.5px] text-muted-foreground">
                {view.tank?.name ?? "No tank"} · {ugx(view.unit_price_ugx)}/L
              </div>
              {view.last_reading ? (
                <div className="mt-1 text-[10.5px]">
                  last shift: {view.last_reading.litres_sold.toFixed(2)} L ·{" "}
                  <span className={cn(view.last_reading.variance_ugx === 0 ? "" : "font-bold text-red-600")}>
                    {view.last_reading.variance_ugx === 0 ? "even" : ugx(view.last_reading.variance_ugx)}
                  </span>
                </div>
              ) : (
                <div className="mt-1 text-[10.5px] text-muted-foreground">no shift signed off yet</div>
              )}
            </button>
          ))}
        </div>
      </section>

      <section className="hax-card">
        <h3 className="text-[13px] font-semibold">The sign-off log</h3>
        <div className="mt-1.5 divide-y text-[11.5px]">
          {(log ?? []).length === 0 ? (
            <p className="py-2 text-muted-foreground">Nothing signed off yet.</p>
          ) : (
            (log ?? []).map((row) => {
              const band = cashBand(row.variance_ugx, row.expected_cash_ugx);
              return (
                <div key={row.id} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
                  <span className="font-semibold">{row.nozzle_code}</span>
                  <span className="text-muted-foreground">{row.attendant_name}</span>
                  <span className="tabular">{row.litres_sold.toFixed(2)} L</span>
                  <span className="tabular">{ugx(row.expected_cash_ugx)}</span>
                  <span className={cn("rounded px-1.5 py-0.5 text-[10px] font-bold", bandClass[band])}>
                    {row.variance_ugx === 0 ? "even" : `${row.variance_ugx > 0 ? "+" : ""}${ugx(row.variance_ugx)}`}
                  </span>
                  <span className="text-[10px] text-muted-foreground">
                    {row.solved_by_name} · {new Date(row.solved_at ?? row.created_at).toLocaleString()}
                  </span>
                </div>
              );
            })
          )}
        </div>
      </section>

      <ShiftDialog view={active} ctx={ctx} onClose={() => setActiveNozzle(null)} />
      <DipstickDialog
        tankId={dipTank}
        capacity={(tanks ?? []).find((tank) => tank.id === dipTank)?.capacity_litres ?? 0}
        ctx={ctx}
        onClose={() => setDipTank(null)}
      />
    </div>
  );
}

function ShiftDialog({ view, ctx, onClose }: { view: NozzleView | null; ctx: PumpCtx | null; onClose: () => void }) {
  const [closing, setClosing] = React.useState("");
  const [test, setTest] = React.useState("0");
  const [cash, setCash] = React.useState("");
  const [opening, setOpening] = React.useState("");
  const [override, setOverride] = React.useState(false);
  const [pinOpen, setPinOpen] = React.useState(false);
  const [approval, setApproval] = React.useState<Approval | null>(null);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    if (view) {
      setClosing("");
      setTest("0");
      setCash("");
      setOpening(formatMeter(view.opening_meter));
      setOverride(false);
      setApproval(null);
    }
  }, [view]);

  const open = Number(opening || 0);
  const close = Number(closing || 0);
  const litres = closing ? litresSold({ openingMeter: open, closingMeter: close, testLitresReturned: Number(test || 0) }) : 0;
  const expected = expectedCash(litres, view?.unit_price_ugx ?? 0);
  const variance = cash ? varianceUgx(Number(cash), expected) : 0;
  const problem = closing
    ? readingProblem({
        openingMeter: open,
        closingMeter: close,
        testLitresReturned: Number(test || 0),
        unitPriceUgx: view?.unit_price_ugx ?? 0,
        actualCashUgx: Number(cash || 0),
      })
    : null;

  const save = async (approved: Approval | null) => {
    if (!ctx || !view) return;
    setBusy(true);
    try {
      await savePumpReading({
        ctx,
        nozzleId: view.nozzle.id,
        openingMeter: open,
        closingMeter: close,
        testLitresReturned: Number(test || 0),
        actualCashUgx: Number(cash || 0),
        approval: approved,
      });
      toast.success(
        `${view.nozzle.nozzle_code} signed off · ${litres.toFixed(2)} L · ${variance === 0 ? "even" : ugx(variance)}`,
      );
      onClose();
    } catch (error) {
      toast.error(error instanceof PumpError ? error.message : "That did not go through.");
    } finally {
      setBusy(false);
    }
  };

  const submit = () => {
    if (!view) return;
    const typedOpening = Math.abs(open - view.opening_meter) > 0.001;
    if (typedOpening && !approval) {
      setPinOpen(true);
      return;
    }
    void save(approval);
  };

  return (
    <>
      <Dialog open={Boolean(view)} onOpenChange={(isOpen) => (isOpen ? null : onClose())}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Gauge className="size-4" /> {view?.nozzle.nozzle_code} · shift sign-off
            </DialogTitle>
            <DialogDescription>
              {view?.tank?.name} · {ugx(view?.unit_price_ugx ?? 0)} per litre
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-2">
            <div className="grid grid-cols-2 gap-2">
              <div>
                <Label htmlFor="opening" className="flex items-center gap-1">
                  Opening <Lock className="size-3" />
                </Label>
                <Input
                  id="opening"
                  inputMode="decimal"
                  value={opening}
                  onChange={(event) => setOpening(event.target.value)}
                  className={cn(approval ? "" : "bg-muted")}
                  disabled={!approval}
                />
              </div>
              <div>
                <Label htmlFor="closing">Closing meter</Label>
                <Input
                  id="closing"
                  inputMode="decimal"
                  value={closing}
                  onChange={(event) => setClosing(event.target.value)}
                  placeholder={view ? formatMeter(view.opening_meter) : "0.00"}
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <Label htmlFor="test">Test litres returned</Label>
                <Input id="test" inputMode="decimal" value={test} onChange={(event) => setTest(event.target.value)} />
              </div>
              <div>
                <Label htmlFor="cash">Cash handed in</Label>
                <Input id="cash" inputMode="numeric" value={cash} onChange={(event) => setCash(event.target.value)} placeholder="0" />
              </div>
            </div>

            <Keypad
              onDigit={(digit) => setClosing((current) => (current === "0" ? digit : `${current}${digit}`))}
              onDot={() => setClosing((current) => (current.includes(".") ? current : `${current || "0"}.`))}
              onClear={() => setClosing("")}
            />

            <div className="rounded-lg border p-2.5 text-[12px]">
              <Row label="Litres sold" value={`${litres.toFixed(2)} L`} />
              <Row label="Expected" value={ugx(expected)} />
              <div className="mt-1 flex items-center justify-between">
                <span className="text-muted-foreground">Variance</span>
                <span className={cn("rounded px-1.5 py-0.5 text-[11px] font-bold", bandClass[cashBand(variance, expected)])}>
                  {cash ? (variance === 0 ? "even" : `${variance > 0 ? "+" : ""}${ugx(variance)}`) : "—"}
                </span>
              </div>
            </div>
            {problem ? <p className="text-[11px] text-red-600">{problem}</p> : null}
            {approval ? (
              <p className="text-[11px] text-emerald-700 dark:text-emerald-300">
                Opening meter overridden with {approval.approved_by_name}'s PIN.
              </p>
            ) : null}
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button onClick={submit} disabled={busy || !closing || Boolean(problem)}>
              {busy ? <Loader2 className="size-4 animate-spin" /> : <Save className="size-4" />}
              Sign off
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ManagerOverrideDialog
        open={pinOpen}
        onOpenChange={setPinOpen}
        permission="stock.adjust"
        title="Change the opening meter"
        detail={`${view?.nozzle.nozzle_code ?? ""}: ${formatMeter(view?.opening_meter ?? 0)} → ${opening}`}
        reason="Opening meter typed by hand"
        onApproved={(approved) => {
          setApproval(approved);
          setOverride(true);
          void save(approved);
        }}
      />
    </>
  );
}

function Keypad({
  onDigit,
  onDot,
  onClear,
}: {
  onDigit: (digit: string) => void;
  onDot: () => void;
  onClear: () => void;
}) {
  const keys = ["7", "8", "9", "4", "5", "6", "1", "2", "3", ".", "0", "C"];
  return (
    <div className="grid grid-cols-4 gap-1.5">
      {keys.map((key) => (
        <Button
          key={key}
          type="button"
          variant={key === "C" ? "outline" : "secondary"}
          className="h-10 text-[15px] font-bold"
          onClick={() => (key === "C" ? onClear() : key === "." ? onDot() : onDigit(key))}
        >
          {key}
        </Button>
      ))}
      <Button
        type="button"
        variant="ghost"
        className="col-span-4 h-7 text-[11px]"
        onClick={() => {
          onClear();
        }}
      >
        clear the reading
      </Button>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between">
      <span className="text-muted-foreground">{label}</span>
      <span className="tabular font-semibold">{value}</span>
    </div>
  );
}

function DipstickDialog({
  tankId,
  capacity,
  ctx,
  onClose,
}: {
  tankId: string | null;
  capacity: number;
  ctx: PumpCtx | null;
  onClose: () => void;
}) {
  const [reading, setReading] = React.useState("");
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    if (tankId) setReading("");
  }, [tankId]);

  const save = async () => {
    if (!ctx || !tankId) return;
    setBusy(true);
    try {
      const result = await recordDipstick({ ctx, tankId, readingLitres: Number(reading || 0) });
      toast.success(
        `Dipstick ${result.variance_litres === 0 ? "agrees with the tank" : `differs by ${result.variance_litres.toFixed(2)} L`}`,
      );
      onClose();
    } catch (error) {
      toast.error(error instanceof PumpError ? error.message : "That did not go through.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={Boolean(tankId)} onOpenChange={(open) => (open ? null : onClose())}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Ruler className="size-4" /> Dipstick reading
          </DialogTitle>
          <DialogDescription>
            The stick is independent of the meter. It is recorded beside the tank's own number, never over it. Capacity{" "}
            {capacity.toLocaleString()} L.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <Label htmlFor="dip">Litres on the stick</Label>
          <Input id="dip" inputMode="decimal" value={reading} onChange={(event) => setReading(event.target.value)} />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save} disabled={busy || !reading}>
            {busy ? <Loader2 className="size-4 animate-spin" /> : <Save className="size-4" />}
            Record
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
