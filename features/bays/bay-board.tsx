"use client";

/**
 * The live bay board — what is in which bay, and for how long.
 *
 * Green is free, amber is occupied, red is waiting to pay, grey is being cleaned.
 * The colour is derived on every render from the bay's status and its open job
 * (`bayColour`), never stored, so a job closed at the till turns the card green
 * without a second write to the bay row.
 *
 * Closing a job is the money moment: the split must total exactly 100%, and the
 * button refuses until it does — `closeProblem` is the same function the engine
 * calls, so the screen cannot offer something the write would reject.
 */
import * as React from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { Car, Check, Coins, Loader2, Plus, Sparkles, Timer } from "lucide-react";
import { toast } from "sonner";
import { useSession } from "@/components/providers/session-provider";
import { useI18n } from "@/lib/i18n/provider";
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
import { getDb } from "@/lib/db";
import { ugx } from "@/lib/format";
import { cn } from "@/lib/utils";
import { VEHICLE_TYPES, type BayJob, type BayTariff, type Product, type VehicleType } from "@/types/domain";
import {
  bayColour,
  baySeconds,
  commissionProblem,
  commissionSum,
  jobTotal,
  priceFor,
} from "@/lib/bays/pricing";
import {
  bayBoard,
  closeBayJob,
  listJobs,
  listTariffs,
  openBayJob,
  payBayJob,
  setBayCleaning,
  setJobSplit,
  BayError,
  type BayCtx,
} from "@/lib/db/bays";

const colourStyle: Record<string, string> = {
  green: "border-success/60 bg-success/10",
  amber: "border-warning/60 bg-warning/10",
  red: "border-red-500 bg-red-50 dark:bg-red-950/30",
  grey: "border-slate-400 bg-slate-100 dark:bg-slate-900/40",
};

const vehicleLabel = (type: VehicleType) =>
  type === "BODA" ? "Boda" : type === "SEDAN" ? "Sedan" : type === "SUV" ? "SUV / van" : "Truck / bus";

const clock = (seconds: number) => {
  const m = Math.floor(seconds / 60);
  const h = Math.floor(m / 60);
  return h > 0 ? `${h}h ${String(m % 60).padStart(2, "0")}m` : `${m}m`;
};

export function BayBoard() {
  const { t } = useI18n();
  const { business, branch, staff, role, can } = useSession();
  const [now, setNow] = React.useState(() => new Date().toISOString());
  const [booking, setBooking] = React.useState<string | null>(null);
  const [splitFor, setSplitFor] = React.useState<BayJob | null>(null);
  const [busy, setBusy] = React.useState<string | null>(null);

  const ctx: BayCtx | null =
    business && branch && staff
      ? { business_id: business.id, branch_id: branch.id, staff: { id: staff.id, full_name: staff.full_name }, role }
      : null;

  const cards = useLiveQuery(async () => (branch?.id ? bayBoard(branch.id) : []), [branch?.id]);
  const tariffs = useLiveQuery(async () => (branch?.id ? listTariffs(branch.id) : []), [branch?.id]);
  const history = useLiveQuery(async () => (branch?.id ? listJobs(branch.id, 8) : []), [branch?.id]);

  const busyCount = (cards ?? []).filter((card) => card.job).length;
  React.useEffect(() => {
    if (busyCount === 0) return;
    const id = window.setInterval(() => setNow(new Date().toISOString()), 30_000);
    return () => window.clearInterval(id);
  }, [busyCount]);

  const run = async (key: string, work: () => Promise<unknown>, ok?: string) => {
    setBusy(key);
    try {
      await work();
      if (ok) toast.success(ok);
    } catch (error) {
      toast.error(error instanceof BayError ? error.message : "That did not go through.");
    } finally {
      setBusy(null);
    }
  };

  if (!branch) return null;

  return (
    <div className="space-y-3">
      {(cards ?? []).length === 0 ? (
        <section className="hax-card">
          <EmptyState
            icon={Car}
            title="No bays set up"
            description="A bay is a wash slot, a lift or a pit. Add them once in Settings → Operations, then the board runs itself."
          />
        </section>
      ) : (
        <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
          {(cards ?? []).map(({ bay, job }) => {
            const colour = bayColour(bay.status, job);
            const total = job ? jobTotal(job.services, job.bay_fee_ugx) : 0;
            return (
              <article key={bay.id} className={cn("rounded-xl border-2 p-3", colourStyle[colour])}>
                <header className="flex items-start justify-between">
                  <div>
                    <div className="text-[13px] font-bold">{bay.name}</div>
                    <div className="text-[10.5px] uppercase tracking-wide text-muted-foreground">
                      {bay.bay_type.replace("_", " ")}
                    </div>
                  </div>
                  <Badge variant={colour === "red" ? "danger" : colour === "amber" ? "warning" : "muted"}>
                    {bay.status}
                  </Badge>
                </header>

                {job ? (
                  <>
                    <div className="mt-2 text-[17px] font-black tracking-tight">{job.vehicle_plate}</div>
                    <div className="text-[11px] text-muted-foreground">
                      {vehicleLabel(job.vehicle_type)} · {job.services.map((s) => s.product_name).join(", ")}
                    </div>
                    <div className="mt-1.5 flex items-center gap-1.5 text-[12px] font-semibold">
                      <Timer className="size-3.5" />
                      {clock(baySeconds(job.started_at, now, job.completed_at))}
                      <span className="tabular ml-auto">{ugx(total)}</span>
                    </div>
                    {job.commission_split.length > 0 ? (
                      <div className="mt-1 text-[10.5px] text-muted-foreground">
                        {job.commission_split.map((person) => `${person.staff_name} ${person.pct}%`).join(" · ")}
                        {commissionSum(job.commission_split) !== 100 ? " · does not total 100%" : ""}
                      </div>
                    ) : null}
                    <div className="mt-2 flex gap-1.5">
                      {job.status === "OPEN" ? (
                        <>
                          <Button size="sm" variant="outline" className="h-9 flex-1" onClick={() => setSplitFor(job)}>
                            <Coins className="size-3.5" /> Split
                          </Button>
                          <Button
                            size="sm"
                            className="h-9 flex-1"
                            disabled={busy === job.id || Boolean(commissionProblem(job.commission_split))}
                            onClick={() =>
                              run(
                                job.id,
                                async () => {
                                  if (!ctx) return;
                                  await closeBayJob({ ctx, jobId: job.id });
                                },
                                `${job.vehicle_plate} is ready to pay`,
                              )
                            }
                          >
                            {busy === job.id ? <Loader2 className="size-3.5 animate-spin" /> : <Check className="size-3.5" />}
                            Close job
                          </Button>
                        </>
                      ) : job.status === "READY_TO_PAY" ? (
                        <Button
                          size="sm"
                          className="h-9 flex-1"
                          disabled={busy === job.id}
                          onClick={() =>
                            run(
                              job.id,
                              async () => {
                                if (!ctx) return;
                                await payBayJob({ ctx, jobId: job.id });
                              },
                              `${job.vehicle_plate} paid — ${bay.name} is free`,
                            )
                          }
                        >
                          {busy === job.id ? <Loader2 className="size-3.5 animate-spin" /> : <Coins className="size-3.5" />}
                          Take payment
                        </Button>
                      ) : null}
                    </div>
                  </>
                ) : (
                  <>
                    <p className="mt-2 text-[11.5px] text-muted-foreground">
                      {bay.status === "CLEANING" ? "Being cleaned." : "Free — book the next vehicle in."}
                    </p>
                    <div className="mt-2 flex gap-1.5">
                      <Button
                        size="sm"
                        className="h-9 flex-1"
                        disabled={!can("sale.create") || bay.status === "CLEANING"}
                        onClick={() => setBooking(bay.id)}
                      >
                        <Plus className="size-3.5" /> Book in
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-9 px-2"
                        aria-label="Toggle cleaning"
                        onClick={() =>
                          run(
                            `${bay.id}-clean`,
                            async () => {
                              if (!ctx) return;
                              await setBayCleaning({ ctx, bayId: bay.id, cleaning: bay.status !== "CLEANING" });
                            },
                          )
                        }
                      >
                        <Sparkles className="size-3.5" />
                      </Button>
                    </div>
                  </>
                )}
              </article>
            );
          })}
        </div>
      )}

      <section className="hax-card">
        <h3 className="text-[13px] font-semibold">The last vehicles</h3>
        <div className="mt-1.5 divide-y text-[11.5px]">
          {(history ?? []).length === 0 ? (
            <p className="py-2 text-muted-foreground">No jobs booked in yet.</p>
          ) : (
            (history ?? []).map((job) => (
              <div key={job.id} className="flex items-center justify-between gap-2 py-1.5">
                <span className="font-semibold">{job.vehicle_plate}</span>
                <span className="text-muted-foreground">{job.services.map((s) => s.product_name).join(", ")}</span>
                <span className="tabular">{ugx(jobTotal(job.services, job.bay_fee_ugx))}</span>
                <Badge variant={job.status === "PAID" ? "success" : job.status === "READY_TO_PAY" ? "warning" : "muted"}>
                  {job.status}
                </Badge>
              </div>
            ))
          )}
        </div>
      </section>

      <BookDialog
        bayId={booking}
        tariffs={tariffs ?? []}
        onClose={() => setBooking(null)}
        ctx={ctx}
      />
      <SplitDialog job={splitFor} onClose={() => setSplitFor(null)} ctx={ctx} />
    </div>
  );
}

function BookDialog({
  bayId,
  tariffs,
  onClose,
  ctx,
}: {
  bayId: string | null;
  tariffs: BayTariff[];
  onClose: () => void;
  ctx: BayCtx | null;
}) {
  const [plate, setPlate] = React.useState("");
  const [vehicle, setVehicle] = React.useState<VehicleType>("SEDAN");
  const [picked, setPicked] = React.useState<string[]>([]);
  const [fee, setFee] = React.useState("0");
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    if (bayId) {
      setPlate("");
      setPicked([]);
      setFee("0");
    }
  }, [bayId]);

  const total =
    tariffs
      .filter((tariff) => picked.includes(tariff.product_id))
      .reduce((sum, tariff) => sum + priceFor(tariff, vehicle), 0) + Number(fee || 0);

  const save = async () => {
    if (!ctx || !bayId) return;
    setBusy(true);
    try {
      await openBayJob({
        ctx,
        bayId,
        plate,
        vehicleType: vehicle,
        serviceProductIds: picked,
        bayFeeUgx: Number(fee || 0),
      });
      toast.success(`${plate.toUpperCase()} is in the bay`);
      onClose();
    } catch (error) {
      toast.error(error instanceof BayError ? error.message : "That did not go through.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={Boolean(bayId)} onOpenChange={(open) => (open ? null : onClose())}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Book a vehicle in</DialogTitle>
          <DialogDescription>The price comes from the vehicle's size, not from the gate.</DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <Label htmlFor="plate">Number plate</Label>
          <Input id="plate" value={plate} onChange={(event) => setPlate(event.target.value)} placeholder="UBG 123A" />
          <Label htmlFor="vehicle">Vehicle size</Label>
          <select
            id="vehicle"
            value={vehicle}
            onChange={(event) => setVehicle(event.target.value as VehicleType)}
            className="h-9 w-full rounded-md border bg-background px-2 text-[12.5px]"
          >
            {VEHICLE_TYPES.map((type) => (
              <option key={type} value={type}>
                {vehicleLabel(type)}
              </option>
            ))}
          </select>
          <Label>Services</Label>
          <div className="space-y-1 rounded-lg border p-2">
            {tariffs.length === 0 ? (
              <p className="text-[11.5px] text-muted-foreground">No service has size prices yet.</p>
            ) : (
              tariffs
                .filter((tariff) => tariff.is_active)
                .map((tariff) => (
                  <label key={tariff.id} className="flex items-center justify-between gap-2 text-[12px]">
                    <span className="flex items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={picked.includes(tariff.product_id)}
                        onChange={(event) =>
                          setPicked((current) =>
                            event.target.checked
                              ? [...current, tariff.product_id]
                              : current.filter((id) => id !== tariff.product_id),
                          )
                        }
                      />
                      {tariff.product_name}
                    </span>
                    <span className="tabular text-muted-foreground">{ugx(priceFor(tariff, vehicle))}</span>
                  </label>
                ))
            )}
          </div>
          <Label htmlFor="bay-fee">Bay fee (pit, lift, water)</Label>
          <NumericInput
            id="bay-fee"
            value={fee === "" ? null : Number(fee)}
            min={0}
            emptyFallback={0}
            onValueChange={(next) => setFee(next == null ? "" : String(next))}
          />
        </div>
        <DialogFooter>
          <div className="mr-auto text-[12.5px] font-semibold">Total {ugx(total)}</div>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save} disabled={busy || plate.trim().length < 3 || picked.length === 0}>
            {busy ? <Loader2 className="size-4 animate-spin" /> : <Plus className="size-4" />}
            Book in
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function SplitDialog({ job, onClose, ctx }: { job: BayJob | null; onClose: () => void; ctx: BayCtx | null }) {
  const { t } = useI18n();
  const { staffList } = useSession();
  const [rows, setRows] = React.useState<{ staff_id: string; staff_name: string; pct: string }[]>([]);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    if (job) {
      setRows(
        job.commission_split.length > 0
          ? job.commission_split.map((person) => ({ ...person, pct: String(person.pct) }))
          : [{ staff_id: "", staff_name: "", pct: "100" }],
      );
    }
  }, [job]);

  const numeric = rows.map((row) => ({ staff_id: row.staff_id, pct: Number(row.pct || 0) }));
  const total = commissionSum(numeric);
  const problem = commissionProblem(numeric);

  const save = async () => {
    if (!ctx || !job) return;
    setBusy(true);
    try {
      await setJobSplit({
        ctx,
        jobId: job.id,
        split: rows.map((row) => ({
          staff_id: row.staff_id,
          staff_name: staffList.find((person) => person.id === row.staff_id)?.full_name ?? row.staff_name,
          pct: Number(row.pct || 0),
        })),
      });
      toast.success(t("bays.splitSaved"));
      onClose();
    } catch (error) {
      toast.error(error instanceof BayError ? error.message : "That did not go through.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={Boolean(job)} onOpenChange={(open) => (open ? null : onClose())}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Who did the work</DialogTitle>
          <DialogDescription>
            Whole percent, and it must add to exactly 100. The shillings are written to commission_tracking when the job closes.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          {rows.map((row, index) => (
            <div key={index} className="flex items-center gap-1.5">
              <select
                value={row.staff_id}
                onChange={(event) =>
                  setRows((current) =>
                    current.map((item, i) => (i === index ? { ...item, staff_id: event.target.value } : item)),
                  )
                }
                className="h-9 flex-1 rounded-md border bg-background px-2 text-[12.5px]"
                aria-label="Person"
              >
                <option value="">Choose a person…</option>
                {staffList.map((person) => (
                  <option key={person.id} value={person.id}>
                    {person.full_name}
                  </option>
                ))}
              </select>
              <NumericInput
                value={row.pct === "" ? null : Number(row.pct)}
                min={1}
                max={100}
                emptyFallback={1}
                onValueChange={(next) =>
                  setRows((current) =>
                    current.map((item, i) => (i === index ? { ...item, pct: next == null ? "" : String(next) } : item)),
                  )
                }
                className="h-9 w-[76px] px-1.5 text-[12px]"
                aria-label="Percent"
              />
            </div>
          ))}
          <div className="flex items-center justify-between">
            <Button
              size="sm"
              variant="outline"
              onClick={() => setRows((current) => [...current, { staff_id: "", staff_name: "", pct: "0" }])}
            >
              <Plus className="size-3.5" /> Add a person
            </Button>
            <span className={cn("text-[12px] font-semibold", total === 100 ? "text-success" : "text-destructive")}>
              {total}% of 100
            </span>
          </div>
          {problem ? <p className="text-[11px] text-red-600">{problem}</p> : null}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save} disabled={busy || Boolean(problem)}>
            {busy ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />}
            Save split
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Unused import guard: products are read for the tariff picker elsewhere. */
export type { Product };
