"use client";

/**
 * Who is at the till — and switching, with a PIN.
 *
 * A shared counter phone is passed between people all day. Every handover is a
 * session: the previous person's session closes, the next one opens, and every
 * sale, void and drawer movement after that carries the new name. The chip row
 * makes the handover one tap, and the PIN is what makes the tap mean something.
 *
 * `settings.shared_device` decides how strict this is:
 *   · on  — the phone locks behind this screen whenever no session is open;
 *   · off — the signed-in person can switch freely (a kiosk or the demo), but
 *           the switch is still recorded.
 */
import * as React from "react";
import { LogOut, ShieldCheck, Users } from "lucide-react";
import { useLiveQuery } from "dexie-react-hooks";
import { useI18n } from "@/lib/i18n/provider";
import { useSession } from "@/components/providers/session-provider";
import { useFeature } from "@/lib/hooks/use-features";
import { getDb } from "@/lib/db";
import { cn, initialsOf } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { PinPad } from "@/components/rbac/pin-pad";
import { ROLE_META } from "@/lib/domain";
import type { UserRoleRecord } from "@/types/domain";

function useBranchTeam(businessId?: string) {
  return useLiveQuery(async () => {
    if (!businessId) return [];
    const db = getDb();
    const rows = await db.users_roles.where("business_id").equals(businessId).toArray();
    return rows
      .filter((row) => row.deleted_at === null && row.is_active)
      .sort((a, b) => a.full_name.localeCompare(b.full_name));
  }, [businessId]);
}

export function StaffSwitchBar({ compact = false }: { compact?: boolean }) {
  const { t } = useI18n();
  const { business, staff, role, activeSession, pinLocked, signInWithPin, switchStaff, signOutStaff } =
    useSession();
  const team = useBranchTeam(business?.id) ?? [];
  const [target, setTarget] = React.useState<UserRoleRecord | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  // Fast PIN switching is a shared-phone feature. Without it the bar still
  // says who is signed in; it just does not offer to swap them mid-queue.
  const switchOn = useFeature("fast_pin_switch");
  const active = activeSession?.staff_id === staff?.id ? activeSession : null;

  async function submit(pin: string) {
    if (!target) return;
    setBusy(true);
    setError(null);
    const ok = await signInWithPin(target.id, pin);
    setBusy(false);
    if (ok) {
      setTarget(null);
    } else {
      setError(t("staffSwitch.wrongPin"));
    }
  }

  return (
    <section className={cn("hax-card p-2.5", compact && "p-2")}>
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-ink font-display text-[11px] font-bold text-background">
            {staff ? initialsOf(staff.full_name) : "—"}
          </span>
          <div className="min-w-0">
            <p className="truncate text-[12.5px] font-bold leading-tight">{staff?.full_name ?? t("staffSwitch.nobody")}</p>
            <p className="truncate text-[10px] text-muted-foreground">
              {t(ROLE_META[role].labelKey)}
              {active ? ` · ${t("staffSwitch.onSince", { time: new Date(active.started_at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }) })}` : ` · ${t("staffSwitch.noSession")}`}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {pinLocked && <Badge variant="brand" size="sm">{t("staffSwitch.pinOn")}</Badge>}
          {switchOn ? (
            <Button variant="outline" size="sm" className="h-8 gap-1 px-2" onClick={() => setTarget(team[0] ?? null)}>
              <Users className="size-3.5" />
              {t("staffSwitch.switch")}
            </Button>
          ) : null}
          {active && (
            <Button
              variant="ghost"
              size="sm"
              className="h-8 px-2 text-muted-foreground"
              onClick={() => void signOutStaff()}
              aria-label={t("staffSwitch.signOut")}
            >
              <LogOut className="size-3.5" />
            </Button>
          )}
        </div>
      </div>

      <Dialog open={Boolean(target)} onOpenChange={(open) => (!open ? setTarget(null) : null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <ShieldCheck className="size-4" />
              {t("staffSwitch.title")}
            </DialogTitle>
            <DialogDescription>{t("staffSwitch.hint")}</DialogDescription>
          </DialogHeader>

          <div className="grid grid-cols-2 gap-1.5">
            {team.map((person) => {
              const isMe = person.id === staff?.id;
              const selected = target?.id === person.id;
              return (
                <button
                  key={person.id}
                  type="button"
                  onClick={() => {
                    setError(null);
                    if (isMe && active) {
                      setTarget(null);
                      return;
                    }
                    setTarget(person);
                  }}
                  className={cn(
                    "rounded-lg border p-2 text-left transition-colors",
                    selected ? "border-foreground bg-muted" : "bg-card hover:border-foreground/40",
                  )}
                >
                  <span className="block truncate text-[12px] font-bold">{person.full_name}</span>
                  <span className="mt-0.5 block truncate text-[10px] text-muted-foreground">
                    {t(ROLE_META[person.role].labelKey)}
                    {isMe ? ` · ${t("staffSwitch.you")}` : ""}
                  </span>
                </button>
              );
            })}
          </div>

          {target && (
            <div className="mt-1 border-t pt-2">
              <p className="mb-2 text-center text-[11px] font-semibold text-muted-foreground">
                {t("staffSwitch.enterPin", { name: target.full_name })}
              </p>
              <PinPad onComplete={submit} busy={busy} error={error} />
              {!pinLocked && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="mt-2 w-full text-[11px] text-muted-foreground"
                  onClick={async () => {
                    if (!target) return;
                    await switchStaff(target.id, "switch");
                    setTarget(null);
                  }}
                >
                  {t("staffSwitch.switchWithoutPin")}
                </Button>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}

/**
 * The lock screen for a shared counter device.
 *
 * Rendered instead of the till when nobody is signed in — never *over* it, so a
 * passer-by cannot reach the cart, the prices or the last receipt behind a blur.
 */
export function PinLockScreen() {
  const { t } = useI18n();
  const { business, signInWithPin } = useSession();
  const team = useBranchTeam(business?.id) ?? [];
  const [target, setTarget] = React.useState<UserRoleRecord | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  async function submit(pin: string) {
    if (!target) return;
    setBusy(true);
    setError(null);
    const ok = await signInWithPin(target.id, pin);
    setBusy(false);
    if (!ok) setError(t("staffSwitch.wrongPin"));
  }

  return (
    <div className="mx-auto mt-4 max-w-sm rounded-xl border bg-card p-4 text-center shadow-raised">
      <span className="mx-auto flex size-11 items-center justify-center rounded-lg bg-brand-soft text-brand-ink">
        <ShieldCheck className="size-5" />
      </span>
      <h1 className="mt-2 font-display text-[17px] font-bold">{t("staffSwitch.locked")}</h1>
      <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">{t("staffSwitch.lockedHint")}</p>

      {!target ? (
        <div className="mt-3 grid gap-1.5">
          {team.length === 0 && <p className="text-[11px] text-muted-foreground">{t("staffSwitch.noTeam")}</p>}
          {team.map((person) => (
            <button
              key={person.id}
              type="button"
              onClick={() => setTarget(person)}
              className="flex items-center justify-between gap-2 rounded-lg border bg-background p-2.5 text-left hover:border-foreground/40"
            >
              <span className="min-w-0">
                <span className="block truncate text-[12.5px] font-bold">{person.full_name}</span>
                <span className="block truncate text-[10px] text-muted-foreground">
                  {t(ROLE_META[person.role].labelKey)}
                </span>
              </span>
              <span className="shrink-0 text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                {t("staffSwitch.enterPinShort")}
              </span>
            </button>
          ))}
        </div>
      ) : (
        <div className="mt-3">
          <p className="mb-2 text-[11px] font-semibold text-muted-foreground">
            {t("staffSwitch.enterPin", { name: target.full_name })}
          </p>
          <PinPad onComplete={submit} busy={busy} error={error} />
          <Button variant="ghost" size="sm" className="mt-2 w-full text-[11px]" onClick={() => setTarget(null)}>
            {t("staffSwitch.otherPerson")}
          </Button>
        </div>
      )}
    </div>
  );
}
