"use client";

/**
 * The drawer gate.
 *
 * Selling without a shift is money with nobody's name on it. This screen is the
 * one moment the till insists: who is behind the counter, their own passkey, and
 * how much change they are starting with. Until all three are answered the cart
 * cannot open — the grid is rendered behind a blocked sheet rather than
 * unmounted, so a half-built cart survives the sign-in.
 *
 * The three parts share one idea: the shift is the drawer's session, the staff
 * session is the person's. A hand-over changes the person and keeps the drawer;
 * a cash-up closes the drawer and forces both to be answered again.
 */

import * as React from "react";
import { ArrowRightLeft, Banknote, Clock, Lock, LockKeyhole, ShieldCheck, Wallet } from "lucide-react";
import { toast } from "sonner";
import { useSession } from "@/components/providers/session-provider";
import { useI18n } from "@/lib/i18n/provider";
import { ugx } from "@/lib/format";
import { openShift, closeShift } from "@/lib/db/mutations";
import { verdictOf, varianceLabel } from "@/lib/shifts";
import { useOperatorLabel } from "@/lib/hooks/use-operator-label";
import type { BranchShiftState } from "@/lib/hooks/use-branch-shift";
import { SecretField } from "@/components/shared/secret-field";
import { NumericInput } from "@/components/ui/numeric-input";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input, Label } from "@/components/ui/input";
import { cn, initialsOf } from "@/lib/utils";
import type { UserRoleRecord } from "@/types/domain";

/* -------------------------------------------------------------------------- */
/* Shared bits                                                                 */
/* -------------------------------------------------------------------------- */

function clockOf(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** The people who may take a drawer: anyone active, operators first. */
export function useDrawerPeople() {
  const { staffList } = useSession();
  return React.useMemo(
    () =>
      [...staffList]
        .filter((p) => p.is_active !== false)
        .sort((a, b) => {
          const rank = (r: UserRoleRecord) => (r.role === "cashier" ? 0 : r.role === "manager" ? 1 : 2);
          return rank(a) - rank(b) || a.full_name.localeCompare(b.full_name);
        }),
    [staffList],
  );
}

/* -------------------------------------------------------------------------- */
/* The gate                                                                    */
/* -------------------------------------------------------------------------- */

export function ShiftGate() {
  const { t } = useI18n();
  const { business, branch, session, signIn, refreshSession } = useSession();
  const { shopLabel, labelFor } = useOperatorLabel();
  const people = useDrawerPeople();

  const [personId, setPersonId] = React.useState<string | null>(null);
  const [secret, setSecret] = React.useState("");
  const [float, setFloat] = React.useState<number | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [lockUntil, setLockUntil] = React.useState<number | null>(null);
  const [now, setNow] = React.useState(() => Date.now());

  const person = people.find((p) => p.id === personId) ?? null;
  const secondsLeft = lockUntil ? Math.max(0, Math.ceil((lockUntil - now) / 1000)) : 0;

  React.useEffect(() => {
    if (!lockUntil) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [lockUntil]);

  React.useEffect(() => {
    if (lockUntil && secondsLeft === 0) {
      setLockUntil(null);
      setError(null);
    }
  }, [lockUntil, secondsLeft]);

  async function start() {
    if (!business || !branch || !person || busy) return;
    if (secret.trim().length < 4) {
      setError(t("shift.needSecret"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await signIn(person.id, secret);
      if (!result.ok) {
        if (result.reason === "locked") {
          setLockUntil(Date.now() + result.secondsLeft * 1000);
          setError(t("shift.locked", { seconds: result.secondsLeft }));
        } else if (result.reason === "inactive") {
          setError(t("shift.inactive"));
        } else if (result.reason === "no_pin") {
          setError(t("shift.noSecret"));
        } else {
          setError(
            result.attemptsLeft > 0
              ? t("shift.wrongSecret", { left: result.attemptsLeft })
              : t("shift.lastChance"),
          );
        }
        setSecret("");
        await refreshSession();
        return;
      }

      await openShift({
        business_id: business.id,
        branch_id: branch.id,
        staff: { id: person.id, full_name: person.full_name },
        role: person.role,
        device_id: session?.device_id ?? null,
        session_id: result.sessionId,
        opening_float: float ?? 0,
      });
      await refreshSession();
      toast.success(t("shift.opened", { name: person.full_name }), {
        description: `${t("shift.float")}: ${ugx(float ?? 0)}`,
      });
      setSecret("");
      setFloat(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("err.save"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto w-full max-w-md space-y-3 py-4">
      <div className="hax-card overflow-hidden">
        <header className="border-b bg-muted/30 px-4 py-3">
          <h2 className="flex items-center gap-2 font-display text-[15px] font-bold">
            <LockKeyhole className="size-4" />
            {t("shift.gateTitle")}
          </h2>
          <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">
            {t("shift.gateBlurb", { label: shopLabel })}
          </p>
        </header>

        <div className="space-y-3.5 p-4">
          {/* 1 — who ------------------------------------------------------- */}
          <div>
            <p className="mb-1.5 flex items-center gap-1.5 text-[10.5px] font-bold uppercase tracking-[0.08em] text-muted-foreground">
              <span className="flex size-4 items-center justify-center rounded-full bg-foreground text-[9px] text-background">1</span>
              {t("shift.who")}
            </p>
            <div className="grid max-h-52 grid-cols-2 gap-1.5 overflow-y-auto pr-0.5">
              {people.map((p) => {
                const chosen = p.id === personId;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => {
                      setPersonId(p.id);
                      setError(null);
                      setSecret("");
                    }}
                    aria-pressed={chosen}
                    className={cn(
                      "flex items-center gap-2 rounded-lg border px-2 py-1.5 text-left transition-colors",
                      chosen ? "border-foreground bg-foreground text-background" : "bg-card hover:border-foreground/40",
                    )}
                  >
                    <span
                      className={cn(
                        "flex size-7 shrink-0 items-center justify-center rounded-full text-[10px] font-bold",
                        chosen ? "bg-background/20" : "bg-muted",
                      )}
                    >
                      {initialsOf(p.full_name)}
                    </span>
                    <span className="min-w-0">
                      <span className="block truncate text-[11.5px] font-semibold leading-tight">{p.full_name}</span>
                      <span className={cn("block truncate text-[9.5px]", chosen ? "text-background/70" : "text-muted-foreground")}>
                        {labelFor(p) || t(`role.${p.role}` as "role.cashier")}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
            {people.length === 0 ? (
              <p className="text-[11px] text-muted-foreground">{t("shift.noPeople")}</p>
            ) : null}
          </div>

          {/* 2 — their passkey --------------------------------------------- */}
          <div>
            <p className="mb-1.5 flex items-center gap-1.5 text-[10.5px] font-bold uppercase tracking-[0.08em] text-muted-foreground">
              <span className="flex size-4 items-center justify-center rounded-full bg-foreground text-[9px] text-background">2</span>
              {t("shift.passkey")}
            </p>
            <SecretField
              value={secret}
              onChange={(next) => {
                setSecret(next);
                setError(null);
              }}
              placeholder={t("shift.passkeyPlaceholder")}
              autoComplete="current-password"
              disabled={!person || busy || secondsLeft > 0}
              onEnter={() => void start()}
            />
            <p className="mt-1 text-[10px] leading-snug text-muted-foreground">
              {secondsLeft > 0 ? t("shift.lockedCountdown", { seconds: secondsLeft }) : t("shift.passkeyHint")}
            </p>
          </div>

          {/* 3 — the float ------------------------------------------------- */}
          <div>
            <p className="mb-1.5 flex items-center gap-1.5 text-[10.5px] font-bold uppercase tracking-[0.08em] text-muted-foreground">
              <span className="flex size-4 items-center justify-center rounded-full bg-foreground text-[9px] text-background">3</span>
              {t("shift.float")}
            </p>
            <NumericInput
              value={float}
              onValueChange={(n) => setFloat(n)}
              min={0}
              placeholder="100000"
              className="tabular text-[15px] font-bold"
              aria-label={t("shift.float")}
            />
            <p className="mt-1 text-[10px] leading-snug text-muted-foreground">{t("shift.floatHint")}</p>
          </div>

          {error ? (
            <p className="flex items-start gap-1.5 rounded-md border border-destructive/30 bg-destructive/5 p-2 text-[11px] font-semibold text-destructive">
              <Lock className="mt-0.5 size-3 shrink-0" />
              {error}
            </p>
          ) : null}

          <Button
            className="w-full"
            variant="brand"
            disabled={!person || secret.trim().length < 4 || busy || secondsLeft > 0}
            onClick={() => void start()}
          >
            <ShieldCheck />
            {busy ? t("shift.opening") : t("shift.open")}
          </Button>
          <p className="text-center text-[10px] leading-snug text-muted-foreground">
            {t("shift.gateFooter")}
          </p>
        </div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* The banner                                                                  */
/* -------------------------------------------------------------------------- */

export function ShiftBanner({ state }: { state: BranchShiftState }) {
  const { t } = useI18n();
  const { staff, business, branch, signIn, refreshSession } = useSession();
  const { labelFor } = useOperatorLabel();
  const people = useDrawerPeople();
  const [switching, setSwitching] = React.useState(false);
  const [cashingUp, setCashingUp] = React.useState(false);

  const shift = state.shift;
  if (!shift || !business || !branch) return null;

  // The person holding the till right now: their session, not the opener's.
  const holder = staff ?? people.find((p) => p.id === shift.opened_by) ?? null;
  const name = holder?.full_name ?? shift.opened_by_name;
  const label = holder ? labelFor(holder) : "";

  return (
    <>
      <section className="hax-card flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2">
        <span className="flex items-center gap-1.5 rounded-md bg-success/10 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-[0.08em] text-success">
          <span className="size-1.5 rounded-full bg-success" />
          {t("shift.onShift")}
        </span>
        <span className="text-[12px] font-semibold">
          {name}
          {label ? <span className="font-normal text-muted-foreground"> ({label})</span> : null}
        </span>
        <span className="flex items-center gap-1 text-[10.5px] text-muted-foreground tabular">
          <Clock className="size-3" />
          {t("shift.since", { time: clockOf(shift.opened_at) })}
        </span>
        <span className="flex items-center gap-1 text-[10.5px] text-muted-foreground tabular">
          <Wallet className="size-3" />
          {t("shift.float")}: {ugx(shift.opening_float)}
        </span>
        <span className="ml-auto flex items-center gap-1.5">
          <Button size="sm" variant="outline" onClick={() => setSwitching(true)}>
            <ArrowRightLeft />
            {t("shift.switch", { label: label || t("role.cashier") })}
          </Button>
          <Button size="sm" variant="outline" onClick={() => setCashingUp(true)}>
            <Banknote />
            {t("shift.cashUp")}
          </Button>
        </span>
      </section>

      {switching ? (
        <SwitchOperatorDialog
          people={people}
          onClose={() => setSwitching(false)}
          onSubmit={async (id, secret) => {
            const result = await signIn(id, secret);
            if (!result.ok) {
              return result.reason === "locked"
                ? t("shift.locked", { seconds: result.secondsLeft })
                : result.reason === "wrong"
                  ? t("shift.wrongSecret", { left: result.attemptsLeft })
                  : t("shift.inactive");
            }
            await refreshSession();
            toast.success(t("shift.switched", { name: people.find((p) => p.id === id)?.full_name ?? "" }));
            setSwitching(false);
            return null;
          }}
        />
      ) : null}

      {cashingUp ? (
        <CashUpDialog
          state={state}
          onClose={() => setCashingUp(false)}
          onDone={async () => {
            await refreshSession();
            setCashingUp(false);
          }}
        />
      ) : null}
    </>
  );
}

/* -------------------------------------------------------------------------- */
/* Hand-over                                                                   */
/* -------------------------------------------------------------------------- */

export function SwitchOperatorDialog({
  people,
  onClose,
  onSubmit,
}: {
  people: UserRoleRecord[];
  onClose: () => void;
  onSubmit: (staffId: string, secret: string) => Promise<string | null>;
}) {
  const { t } = useI18n();
  const { labelFor } = useOperatorLabel();
  const [personId, setPersonId] = React.useState<string | null>(null);
  const [secret, setSecret] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  return (
    <Dialog open onOpenChange={(open) => (!open ? onClose() : null)}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ArrowRightLeft className="size-4" />
            {t("shift.switchTitle")}
          </DialogTitle>
          <DialogDescription>{t("shift.switchBlurb")}</DialogDescription>
        </DialogHeader>

        <div className="max-h-48 space-y-1.5 overflow-y-auto">
          {people.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => {
                setPersonId(p.id);
                setError(null);
              }}
              aria-pressed={p.id === personId}
              className={cn(
                "flex w-full items-center gap-2 rounded-lg border px-2.5 py-1.5 text-left",
                p.id === personId ? "border-foreground bg-foreground text-background" : "bg-card",
              )}
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[12px] font-semibold">{p.full_name}</span>
                <span className={cn("block text-[10px]", p.id === personId ? "text-background/70" : "text-muted-foreground")}>
                  {labelFor(p) || t(`role.${p.role}` as "role.cashier")}
                </span>
              </span>
            </button>
          ))}
        </div>

        <SecretField
          value={secret}
          onChange={(next) => {
            setSecret(next);
            setError(null);
          }}
          placeholder={t("shift.passkeyPlaceholder")}
          autoComplete="current-password"
          onEnter={async () => {
            if (!personId || busy) return;
            setBusy(true);
            setError(await onSubmit(personId, secret));
            setBusy(false);
          }}
        />
        {error ? <p className="text-[11px] font-semibold text-destructive">{error}</p> : null}

        <div className="flex gap-2">
          <Button variant="outline" className="flex-1" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button
            className="flex-1"
            disabled={!personId || secret.trim().length < 4 || busy}
            onClick={async () => {
              if (!personId) return;
              setBusy(true);
              setError(await onSubmit(personId, secret));
              setBusy(false);
            }}
          >
            {t("shift.switchGo")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/* -------------------------------------------------------------------------- */
/* Cash-up                                                                     */
/* -------------------------------------------------------------------------- */

export function CashUpDialog({
  state,
  onClose,
  onDone,
}: {
  state: BranchShiftState;
  onClose: () => void;
  onDone: () => Promise<void>;
}) {
  const { t } = useI18n();
  const { business, branch, staff, role, session } = useSession();
  const [counted, setCounted] = React.useState<number | null>(null);
  const [reason, setReason] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const shift = state.shift;
  if (!shift || !business || !branch) return null;

  const expected = state.expected;
  const verdict = verdictOf(counted, expected);
  const needsReason = counted !== null && verdict.amount !== 0;

  const tone =
    counted === null
      ? "border-input bg-muted/20"
      : verdict.severity === "ok"
        ? "border-success/40 bg-success/10"
        : "border-warning/50 bg-warning/10";

  async function finish() {
    if (!business || !branch || !staff || !shift || counted === null || busy) return;
    if (needsReason && reason.trim().length < 3) {
      setError(t("shift.reasonRequired"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await closeShift({
        business_id: business.id,
        branch_id: branch.id,
        staff: { id: staff.id, full_name: staff.full_name },
        role,
        device_id: session?.device_id ?? null,
        session_id: null,
        shift,
        expected_cash: expected,
        expected_mtn: state.mtn,
        expected_airtel: state.airtel,
        counted_cash: counted,
        counted_mtn: state.mtn,
        counted_airtel: state.airtel,
        reason: reason.trim() || null,
      });
      toast.success(t("shift.closed"), {
        description: varianceLabel(
          verdictOf(counted, expected),
          (n) => ugx(n),
        ),
      });
      if (result.status === "flagged") {
        toast.warning(t("shift.flagged"), { description: t("shift.flaggedHint") });
      }
      await onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("err.save"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => (!open ? onClose() : null)}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Banknote className="size-4" />
            {t("shift.cashUpTitle")}
          </DialogTitle>
          <DialogDescription>
            {shift.opened_by_name} · {clockOf(shift.opened_at)} · {t("shift.float")} {ugx(shift.opening_float)}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-2.5">
          <ul className="divide-y rounded-lg border text-[11.5px]">
            <li className="flex justify-between px-2.5 py-1.5">
              <span className="text-muted-foreground">{t("shift.openingFloat")}</span>
              <span className="font-semibold tabular">{ugx(shift.opening_float)}</span>
            </li>
            <li className="flex justify-between px-2.5 py-1.5">
              <span className="text-muted-foreground">{t("shift.cashSales")}</span>
              <span className="font-semibold tabular">+ {ugx(state.cashIn)}</span>
            </li>
            <li className="flex justify-between px-2.5 py-1.5">
              <span className="text-muted-foreground">{t("shift.cashOut")}</span>
              <span className="font-semibold tabular">− {ugx(state.cashOut)}</span>
            </li>
            <li className="flex justify-between bg-muted/40 px-2.5 py-2 text-[12.5px]">
              <span className="font-bold">{t("shift.expected")}</span>
              <span className="font-bold tabular">{ugx(expected)}</span>
            </li>
          </ul>

          <div>
            <Label htmlFor="cash-counted" className="text-[10.5px] uppercase tracking-wide text-muted-foreground">
              {t("shift.counted")}
            </Label>
            <NumericInput
              id="cash-counted"
              value={counted}
              onValueChange={setCounted}
              min={0}
              placeholder="0"
              className="mt-1 h-11 text-[17px] font-bold tabular"
              autoFocus
            />
          </div>

          <div className={cn("rounded-lg border px-2.5 py-2", tone)}>
            <div className="flex items-center justify-between text-[11px]">
              <span className="font-semibold uppercase tracking-[0.08em] text-muted-foreground">
                {t("shift.variance")}
              </span>
              <span
                className={cn(
                  "font-bold tabular",
                  counted === null
                    ? "text-muted-foreground"
                    : verdict.severity === "ok"
                      ? "text-success"
                      : "text-warning",
                )}
              >
                {counted === null
                  ? "—"
                  : verdict.severity === "ok"
                    ? t("shift.balanced")
                    : verdict.direction === "short"
                      ? t("shift.shortage", { amount: ugx(Math.abs(verdict.amount)) })
                      : t("shift.overage", { amount: ugx(Math.abs(verdict.amount)) })}
              </span>
            </div>
          </div>

          {needsReason ? (
            <div>
              <Label htmlFor="cash-reason" className="text-[10.5px] uppercase tracking-wide text-muted-foreground">
                {t("shift.reason")}
              </Label>
              <Input
                id="cash-reason"
                value={reason}
                onChange={(e) => {
                  setReason(e.target.value);
                  setError(null);
                }}
                placeholder={t("shift.reasonPlaceholder")}
                className="mt-1 h-9 text-[12px]"
              />
            </div>
          ) : null}

          {error ? <p className="text-[11px] font-semibold text-destructive">{error}</p> : null}
        </div>

        <div className="flex gap-2">
          <Button variant="outline" className="flex-1" onClick={onClose} disabled={busy}>
            {t("common.cancel")}
          </Button>
          <Button className="flex-1" onClick={() => void finish()} disabled={counted === null || busy}>
            {busy ? t("shift.closing") : t("shift.close")}
          </Button>
        </div>
        <p className="text-center text-[10px] leading-snug text-muted-foreground">{t("shift.closeHint")}</p>
      </DialogContent>
    </Dialog>
  );
}
