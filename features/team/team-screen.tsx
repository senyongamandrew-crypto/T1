"use client";

/**
 * Team & access — the screen where the owner hands out what a person may do.
 *
 * Three ideas, in the order they appear:
 *
 *   1. **A role** is the starting point, not the whole story. A shop with one
 *      trusted cashier who also receives the evening delivery does not need a new
 *      job title; they need two extra ticks on one person.
 *   2. **Overrides are exceptions**, shown against what the role already gives.
 *      The matrix reads "tick = allowed, empty = not", and the little dot beside
 *      a row says whether the tick came from the role or from this person.
 *   3. **A PIN belongs to the person.** The owner sets it in person, never sees
 *      it again, and the last two digits are the only thing the shop can read.
 */
import * as React from "react";
import Link from "next/link";
import { useLiveQuery } from "dexie-react-hooks";
import {
  Check, Clock, KeyRound, Plus, ShieldCheck, ShieldMinus, Users,
} from "lucide-react";
import { toast } from "sonner";
import { useSession } from "@/components/providers/session-provider";
import { useI18n } from "@/lib/i18n/provider";
import { getDb } from "@/lib/db";
import {
  hasPasskey,
  listStaff,
  recentSessions,
  resetStaffPassword,
  setStaffActive,
  setStaffJobTitle,
  updateStaffAccess,
  overridesOf,
} from "@/lib/db/staff";
import { SecretField } from "@/components/shared/secret-field";
import { passwordProblem } from "@/lib/auth/password";
import { useOperatorLabel } from "@/lib/hooks/use-operator-label";
import {
  PERMISSION_GROUPS, PERMISSION_LABELS, ROLE_META, USER_ROLES, type Permission, type UserRole,
} from "@/lib/domain";
import { describeAccess, effectivePermissions, sanitiseOverrides, type PermissionOverrides } from "@/lib/rbac";
import { prettyPhone } from "@/lib/format";
import { cn, initialsOf } from "@/lib/utils";
import { PageHeader } from "@/components/shell/app-header";
import { RoleBadge } from "@/components/shell/role-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { AddStaffForm } from "@/features/settings/settings-forms";
import type { TranslationKey } from "@/lib/i18n";
import type { StaffSession, UserRoleRecord } from "@/types/domain";

/** How a session started, and how it ended — as literals the i18n audit can see. */
const STARTED_BY: Record<StaffSession["started_by"], TranslationKey> = {
  pin: "team.sessionPin",
  switch: "team.sessionSwitched",
  auto: "team.sessionAuto",
};

const ENDED_BY: Record<NonNullable<StaffSession["ended_reason"]>, TranslationKey> = {
  signed_out: "team.sessionSignedOut",
  switched: "team.sessionSwitched",
  inactive: "team.sessionInactive",
  closed: "team.sessionClosed",
  timeout: "team.sessionTimeout",
};

function useTeam(businessId?: string) {
  return useLiveQuery(async () => (businessId ? listStaff(businessId) : []), [businessId]);
}

function useOpenSessions(businessId?: string) {
  return useLiveQuery(async () => {
    if (!businessId) return [] as StaffSession[];
    const rows = await getDb().staff_sessions.where("business_id").equals(businessId).toArray();
    return rows.filter((s) => s.ended_at === null);
  }, [businessId]);
}

export function TeamScreen() {
  const { t } = useI18n();
  const { business, branch, staff, role, can, refresh, session, activeSession } = useSession();
  const { shopLabel, labelFor } = useOperatorLabel();
  const team = useTeam(business?.id) ?? [];
  const openSessions = useOpenSessions(business?.id) ?? [];
  const sessions = useLiveQuery(
    async () => (business?.id ? recentSessions(business.id, 8) : []),
    [business?.id],
  );
  const [editing, setEditing] = React.useState<UserRoleRecord | null>(null);
  const [pinning, setPinning] = React.useState<UserRoleRecord | null>(null);
  const [adding, setAdding] = React.useState(false);
  const canManage = can("staff.manage");

  const ctx = business && staff
    ? {
        business_id: business.id,
        branch_id: branch?.id ?? "",
        staff: { id: staff.id, full_name: staff.full_name },
        role,
        device_id: session?.device_id ?? null,
        session_id: activeSession?.id ?? null,
      }
    : null;

  const byId = new Map(team.map((person) => [person.id, person]));

  return (
    <div className="space-y-3.5">
      <PageHeader
        title={t("team.title")}
        subtitle={t("team.subtitle", {
          count: team.length,
          roles: new Set(team.map((u) => u.role)).size,
        })}
      />

      <section className="hax-card overflow-hidden">
        <header className="flex items-center justify-between border-b px-3.5 py-2.5">
          <h2 className="flex items-center gap-2 font-display text-[13px] font-bold">
            <Users className="size-4 text-muted-foreground" />
            {t("settings.staff")}
          </h2>
          {canManage ? (
            <Button variant="ghost" size="sm" onClick={() => setAdding((v) => !v)}>
              <Plus className="size-3.5" /> {t("team.addStaff")}
            </Button>
          ) : (
            <span className="text-[10px] font-semibold text-muted-foreground">{t("settings.ownerOnly")}</span>
          )}
        </header>

        <ul className="divide-y">
          {team.map((person) => {
            const open = openSessions.find((s) => s.staff_id === person.id);
            const overrides = overridesOf(person);
            return (
              <li key={person.id} className="flex flex-wrap items-center gap-2.5 px-3.5 py-2.5">
                <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted font-display text-[11px] font-bold">
                  {initialsOf(person.full_name)}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-[12.5px] font-semibold">{person.full_name}</span>
                    {person.role === "cashier" && (
                      <span className="text-[10px] font-semibold text-muted-foreground">
                        {labelFor(person)}
                      </span>
                    )}
                    {person.is_active === false && <Badge variant="muted" size="sm">{t("team.inactive")}</Badge>}
                    {open && <Badge variant="success" size="sm">{t("team.openSession", { time: short(open.started_at) })}</Badge>}
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[10.5px] text-muted-foreground">
                    <span className="tabular">{prettyPhone(person.phone)}</span>
                    <span className="size-[3px] rounded-full bg-border" />
                    <span>{describeAccess(person.role, overrides, t)}</span>
                    <span className="size-[3px] rounded-full bg-border" />
                    <span className="inline-flex items-center gap-1">
                      <KeyRound className="size-2.5" />
                      {hasPasskey(person)
                        ? t("team.passkeyHint", { hint: person.pin_hint ?? "••" })
                        : person.pin_hash
                          ? t("team.legacyPin")
                          : t("team.noPin")}
                    </span>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-1">
                  <RoleBadge
                    role={person.role}
                    label={person.role === "cashier" ? shopLabel : t(`role.${person.role}` as "role.owner")}
                  />
                  {/* Anyone may change their own; an owner or manager may change
                      anybody else's — but never without proving who they are. */}
                  {canManage && (person.role !== "owner" || person.id === staff?.id) && (
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-7 px-2 text-[10.5px]"
                      onClick={() => setPinning(person)}
                    >
                      {person.id === staff?.id
                        ? t("team.changeMyPasskey")
                        : hasPasskey(person)
                          ? t("team.resetPasskey")
                          : t("team.setPasskey")}
                    </Button>
                  )}
                  {canManage && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 px-2 text-[10.5px]"
                      onClick={() => setEditing(person)}
                    >
                      <ShieldCheck className="size-3" />
                      {t("team.edit")}
                    </Button>
                  )}
                  {canManage && person.role !== "owner" && (
                    <Switch
                      checked={person.is_active !== false}
                      aria-label={person.is_active === false ? t("team.activate") : t("team.deactivate")}
                      onCheckedChange={async (next) => {
                        if (!ctx) return;
                        try {
                          await setStaffActive({ ctx, staffId: person.id, active: next });
                          await refresh();
                          toast.success(next ? t("team.activate") : t("team.deactivate"), { description: person.full_name });
                        } catch (err) {
                          toast.error(err instanceof Error ? err.message : t("err.permission"));
                        }
                      }}
                    />
                  )}
                </div>
              </li>
            );
          })}
        </ul>

        {adding && <AddStaffForm onDone={() => setAdding(false)} />}

        <div className="flex items-center justify-between gap-2 border-t bg-muted/30 px-3.5 py-2">
          <Link href="/audit" className="text-[10.5px] font-semibold text-brand-ink hover:underline">
            {t("team.auditLink")}
          </Link>
          <span className="text-[10px] text-muted-foreground">
            {USER_ROLES.length} roles · {PERMISSION_GROUPS.reduce((n, g) => n + g.permissions.length, 0)} permissions
          </span>
        </div>
      </section>

      {/* Recent shifts ------------------------------------------------------ */}
      <section className="hax-card overflow-hidden">
        <header className="flex items-center justify-between border-b px-3.5 py-2.5">
          <h2 className="flex items-center gap-2 font-display text-[13px] font-bold">
            <Clock className="size-4 text-muted-foreground" />
            {t("team.sessions")}
          </h2>
          <Badge variant="muted">{(sessions ?? []).length}</Badge>
        </header>
        {(sessions ?? []).length === 0 ? (
          <p className="px-3.5 py-4 text-[11.5px] text-muted-foreground">{t("team.sessionsEmpty")}</p>
        ) : (
          <ul className="divide-y">
            {(sessions ?? []).map((s) => (
              <li key={s.id} className="flex items-center gap-2 px-3.5 py-2">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[12px] font-semibold">
                    {byId.get(s.staff_id)?.full_name ?? s.staff_name}
                  </span>
                  <span className="block truncate text-[10px] text-muted-foreground">
                    {t(`role.${s.role}` as "role.owner")} · {short(s.started_at)}
                    {s.ended_at ? ` → ${short(s.ended_at)}` : ""}
                    {s.note ? ` · ${s.note}` : ""}
                  </span>
                </span>
                <Badge variant={s.ended_at === null ? "success" : "muted"} size="sm">
                  {s.ended_at === null ? t("team.sessionOpen") : t(ENDED_BY[s.ended_reason ?? "signed_out"])}
                </Badge>
                <span className="ml-1 shrink-0 text-[9.5px] uppercase tracking-wide text-muted-foreground">
                  {t(STARTED_BY[s.started_by])}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <AccessDialog
        person={editing}
        onClose={() => setEditing(null)}
        onSave={async (nextRole, overrides, title) => {
          if (!ctx || !editing) return;
          try {
            await updateStaffAccess({ ctx, staffId: editing.id, role: nextRole, overrides });
            if ((editing.job_title ?? "") !== title) {
              await setStaffJobTitle({ ctx, staffId: editing.id, title });
            }
            await refresh();
            toast.success(t("team.accessSaved"), { description: editing.full_name });
            setEditing(null);
          } catch (err) {
            toast.error(err instanceof Error ? err.message : t("err.permission"));
          }
        }}
      />

      <PasswordResetDialog
        person={pinning}
        onClose={() => setPinning(null)}
        onSave={async (password, actorPassword) => {
          if (!ctx || !pinning) return;
          await resetStaffPassword({
            ctx,
            staffId: pinning.id,
            password,
            actorPassword,
          });
          await refresh();
          toast.success(
            hasPasskey(pinning)
              ? t("team.passkeyReset", { name: pinning.full_name })
              : t("team.passkeySet", { name: pinning.full_name }),
            { description: `••${password.slice(-2)}` },
          );
          setPinning(null);
        }}
      />
    </div>
  );
}

const short = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });


/**
 * The permission matrix for one person.
 *
 * A tick means "may"; a tick with a dot means "may, because of the role"; a tick
 * with a star means "may, because the owner said so". Unticking something the role
 * grants writes a revocation, which is how you stop one cashier voiding sales
 * without inventing a sixth role.
 */
function AccessDialog({
  person,
  onClose,
  onSave,
}: {
  person: UserRoleRecord | null;
  onClose: () => void;
  onSave: (role: UserRole, overrides: PermissionOverrides | null, title: string) => Promise<void>;
}) {
  const { t } = useI18n();
  const { shopLabel } = useOperatorLabel();
  const [role, setRole] = React.useState<UserRole>(person?.role ?? "cashier");
  const [title, setTitle] = React.useState("");
  const [granted, setGranted] = React.useState<Set<Permission>>(new Set());
  const [revoked, setRevoked] = React.useState<Set<Permission>>(new Set());
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    if (!person) return;
    const o = overridesOf(person);
    setRole(person.role);
    setTitle(person.job_title ?? "");
    setGranted(new Set(o?.granted ?? []));
    setRevoked(new Set(o?.revoked ?? []));
  }, [person?.id]);

  if (!person) return null;

  const base = effectivePermissions(role);
  const effective = new Set([...base].filter((p) => !revoked.has(p)).concat([...granted]));

  const toggle = (permission: Permission) => {
    const inRole = base.has(permission);
    const isOn = effective.has(permission);
    if (isOn) {
      // Turning something off: revoke it. If it was an extra, just drop the grant.
      setGranted((g) => {
        const next = new Set(g);
        next.delete(permission);
        return next;
      });
      if (inRole) setRevoked((r) => new Set(r).add(permission));
    } else {
      setRevoked((r) => {
        const next = new Set(r);
        next.delete(permission);
        return next;
      });
      if (!inRole) setGranted((g) => new Set(g).add(permission));
    }
  };

  return (
    <Dialog open onOpenChange={(open) => (!open ? onClose() : null)}>
      <DialogContent className="max-h-[85dvh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ShieldCheck className="size-4" />
            {t("team.editTitle", { name: person.full_name })}
          </DialogTitle>
          <DialogDescription>{t("team.overridesHint")}</DialogDescription>
        </DialogHeader>

        <div>
          <Label htmlFor="team-title">{t("team.jobTitle")}</Label>
          <Input
            id="team-title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={role === "cashier" ? shopLabel : t(`role.${role}` as "role.owner")}
            maxLength={24}
            className="mt-1 h-9 text-[12.5px]"
          />
          <p className="mt-1 text-[10.5px] leading-snug text-muted-foreground">
            {t("team.jobTitleHint", { label: shopLabel })}
          </p>
        </div>

        <div>
          <Label htmlFor="team-role">{t("team.roleLabel")}</Label>
          <div className="mt-1 grid grid-cols-2 gap-1.5">
            {USER_ROLES.map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => setRole(r)}
                className={cn(
                  "rounded-lg border p-2 text-left transition-colors",
                  r === role ? "border-foreground bg-muted" : "hover:border-foreground/40",
                )}
              >
                <span className="flex items-center gap-1 text-[11.5px] font-bold">
                  {r === role ? <Check className="size-3" /> : null}
                  {t(`role.${r}` as "role.owner")}
                </span>
                <span className="mt-0.5 line-clamp-2 block text-[9.5px] leading-snug text-muted-foreground">
                  {t(ROLE_META[r].descKey)}
                </span>
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-3">
          {PERMISSION_GROUPS.map((group) => (
            <div key={group.key}>
              <div className="hax-eyebrow mb-1">{t(group.labelKey)}</div>
              <ul className="divide-y rounded-lg border">
                {group.permissions.map((permission) => {
                  const on = effective.has(permission);
                  const extra = granted.has(permission);
                  const removed = revoked.has(permission) && base.has(permission);
                  return (
                    <li key={permission} className="flex items-center gap-2 px-2 py-1.5">
                      <button
                        type="button"
                        onClick={() => toggle(permission)}
                        aria-pressed={on}
                        className={cn(
                          "flex size-5 shrink-0 items-center justify-center rounded border transition-colors",
                          on ? "border-foreground bg-foreground text-background" : "border-border",
                        )}
                      >
                        {on ? <Check className="size-3" /> : null}
                      </button>
                      <span className="min-w-0 flex-1 truncate text-[11.5px]">
                        {t(PERMISSION_LABELS[permission])}
                      </span>
                      {extra && (
                        <span className="shrink-0 text-[9px] font-bold uppercase tracking-wide text-brand-ink">
                          {t("team.granted")}
                        </span>
                      )}
                      {removed && (
                        <span className="inline-flex shrink-0 items-center gap-0.5 text-[9px] font-bold uppercase tracking-wide text-destructive">
                          <ShieldMinus className="size-2.5" />
                          {t("team.revoked")}
                        </span>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>

        <div className="flex gap-2">
          <Button variant="outline" className="flex-1" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button
            className="flex-1"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              const overrides = sanitiseOverrides(
                role,
                { granted: [...granted], revoked: [...revoked] },
                PERMISSION_GROUPS.flatMap((g) => g.permissions),
              );
              await onSave(
                role,
                overrides.granted.length || overrides.revoked.length ? overrides : null,
                title.trim(),
              );
              setBusy(false);
            }}
          >
            {t("team.saveAccess")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Set or reset somebody's passkey.
 *
 * Two fields, not one: the new key, and the key of the owner or manager doing
 * it. The second is what stops a phone left unattended on the counter from
 * becoming somebody else's account. It is checked without charging a failure to
 * the person typing — a mistyped confirmation must not lock the manager out of
 * their own shop.
 */
function PasswordResetDialog({
  person,
  onClose,
  onSave,
}: {
  person: UserRoleRecord | null;
  onClose: () => void;
  onSave: (password: string, actorPassword: string) => Promise<void>;
}) {
  const { t } = useI18n();
  const { staff } = useSession();
  const [password, setPassword] = React.useState("");
  const [actorPassword, setActorPassword] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    setPassword("");
    setActorPassword("");
    setError(null);
  }, [person?.id]);

  if (!person) return null;

  const problem = passwordProblem(password);
  const self = staff?.id === person.id;
  const cardTitle = self
    ? t("team.passkeySelf")
    : hasPasskey(person)
      ? t("team.passkeyReset", { name: person.full_name })
      : t("team.passkeySet", { name: person.full_name });

  return (
    <Dialog open onOpenChange={(open) => (!open ? onClose() : null)}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <KeyRound className="size-4" />
            {cardTitle}
          </DialogTitle>
          <DialogDescription>
            {self ? t("team.passkeySelfHint") : t("team.passkeyDialogHint")}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-2">
          <div>
            <Label htmlFor="reset-password" className="text-[10.5px] uppercase tracking-wide text-muted-foreground">
              {t("team.newPasskey")}
            </Label>
            <SecretField
              id="reset-password"
              value={password}
              onChange={(next) => {
                setPassword(next);
                setError(null);
              }}
              placeholder={t("ob.passwordPlaceholder")}
              autoComplete="new-password"
              autoFocus
            />
            <p
              className={cn(
                "mt-1 text-[10.5px] leading-snug",
                password && problem ? "font-semibold text-destructive" : "text-muted-foreground",
              )}
            >
              {password && problem ? t("ob.passwordWeak") : t("ob.passwordHint")}
            </p>
          </div>

          <div>
            <Label htmlFor="reset-actor" className="text-[10.5px] uppercase tracking-wide text-muted-foreground">
              {t("team.yourPasskey")}
            </Label>
            <SecretField
              id="reset-actor"
              value={actorPassword}
              onChange={(next) => {
                setActorPassword(next);
                setError(null);
              }}
              placeholder={t("team.yourPasskeyPlaceholder")}
              autoComplete="current-password"
            />
            <p className="mt-1 text-[10.5px] leading-snug text-muted-foreground">
              {t("team.yourPasskeyHint")}
            </p>
          </div>

          {error ? <p className="text-[11px] font-semibold text-destructive">{error}</p> : null}
        </div>

        <div className="flex gap-2">
          <Button variant="outline" className="flex-1" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button
            className="flex-1"
            disabled={problem !== null || actorPassword.length < 4 || busy}
            onClick={async () => {
              setBusy(true);
              setError(null);
              try {
                await onSave(password, actorPassword);
              } catch (err) {
                setError(err instanceof Error ? err.message : t("err.permission"));
              } finally {
                setBusy(false);
              }
            }}
          >
            {t("common.save")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
