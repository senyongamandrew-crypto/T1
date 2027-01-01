"use client";

/**
 * Who is signed in, which business they are working in, and which branch.
 *
 * Multi-tenant shape: one login can belong to several businesses (`users_roles.role`
 * per business), each with its own branches and staff. Everything downstream —
 * queries, permissions, receipts, the header — reads the *active* business from
 * here and never from a constant, which is what keeps tenants apart.
 */

import * as React from "react";
import { toast } from "sonner";
import { useI18n } from "@/lib/i18n/provider";
import { ROLE_META, type Permission, type UserRole } from "@/lib/domain";
import {
  denialMessage,
  effectivePermissions,
  type PermissionOverrides,
} from "@/lib/rbac";
import * as staffDb from "@/lib/db/staff";
import type { Approval } from "@/lib/db/staff";
import type { StaffSession } from "@/types/domain";
import type { Branch, Business, UserRoleRecord } from "@/types/domain";
import { getDb, getMeta, setMeta } from "@/lib/db";
import { ensureFeatureConfig } from "@/lib/db/features";
import { markLaunchChoice } from "@/lib/workspace/launch";
import {
  FRESH_START_ON_LOAD,
  SESSION_META_KEY,
  defaultSession,
  seedIfNeeded,
  retireSampleShopOnce,
  type DemoSession,
} from "@/lib/db/seed";

/** Why a passkey was refused, in a shape the sign-in screens can render. */
export type SignInResult =
  | { ok: true; needsUpgrade: boolean; sessionId: string }
  | {
      ok: false;
      reason: "wrong" | "locked" | "inactive" | "no_pin";
      attemptsLeft: number;
      secondsLeft: number;
      needsUpgrade: boolean;
    };

type SessionContextValue = {
  ready: boolean;
  error: string | null;
  /** Every business this login can open, newest activity first. */
  businesses: Business[];
  business: Business | null;
  hasBusiness: boolean;
  branches: Branch[];
  branch: Branch | null;
  staff: UserRoleRecord | null;
  /** Staff of the ACTIVE business only — never another tenant's team. */
  staffList: UserRoleRecord[];
  role: UserRole;
  session: DemoSession | null;
  setRole: (role: UserRole) => Promise<void>;
  setBranch: (branchId: string) => Promise<void>;
  switchBusiness: (businessId: string) => Promise<void>;
  /** Re-reads businesses/branches/staff after onboarding or a settings edit. */
  refresh: () => Promise<void>;
  /** Role-aware permission check, with this person's overrides applied. */
  can: (permission: Permission) => boolean;
  /** Same, but toasts a clear denial message when the role is not allowed. */
  requirePermission: (permission: Permission) => boolean;
  /** Everything this person may do — role plus per-staff exceptions. */
  permissions: Set<Permission>;
  /** The staff session currently open on this device, if any. */
  activeSession: StaffSession | null;
  /** True when the shop runs this device behind a PIN (shared counter phone). */
  pinLocked: boolean;
  /**
   * Sign a person in with their own passkey — opens a session and says why it
   * failed (wrong, locked, inactive) when it does.
   */
  signIn: (staffId: string, secret: string) => Promise<SignInResult>;
  /** Boolean wrapper over `signIn`, for the numeric keypads that predate it. */
  signInWithPin: (staffId: string, pin: string) => Promise<boolean>;
  /** Quick switch from an unlocked screen (demo switcher, trusted kiosk). */
  switchStaff: (staffId: string, startedBy?: StaffSession["started_by"]) => Promise<boolean>;
  /** Close the session on this device. */
  signOutStaff: () => Promise<void>;
  /**
   * Ask for a manager's PIN to allow a restricted action. Resolves to the
   * approval (who allowed it) or null when it was refused/cancelled.
   */
  approveWithManagerPin: (
    permission: Permission,
    pin: string,
    opts?: { reason?: string | null },
  ) => Promise<Approval | null>;
  /** Re-read the open session after a shift close, sign-in or staff edit. */
  refreshSession: () => Promise<void>;
};

const SessionContext = React.createContext<SessionContextValue | null>(null);

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const { t } = useI18n();
  const [ready, setReady] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [session, setSession] = React.useState<DemoSession | null>(null);
  const [businesses, setBusinesses] = React.useState<Business[]>([]);
  const [business, setBusiness] = React.useState<Business | null>(null);
  const [branches, setBranches] = React.useState<Branch[]>([]);
  const [staffList, setStaffList] = React.useState<UserRoleRecord[]>([]);
  const [staff, setStaff] = React.useState<UserRoleRecord | null>(null);
  const [activeSession, setActiveSession] = React.useState<StaffSession | null>(null);

  const load = React.useCallback(async () => {
    const db = getDb();
    const stored = (await getMeta<DemoSession>(SESSION_META_KEY)) ?? null;

    const [bizRows, branchRows, teamRows] = await Promise.all([
      db.businesses.toArray(),
      db.branches.toArray(),
      db.users_roles.toArray(),
    ]);

    // Only tenants we actually have a role in.
    const myBusinessIds = new Set(teamRows.map((u) => u.business_id));
    const mine = bizRows
      .filter((b) => !b.deleted_at && myBusinessIds.has(b.id))
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at));

    const selected = mine.find((b) => b.id === stored?.business_id) ?? mine[0] ?? null;

    /**
     * A shop that predates the feature registry has a category and no switchboard.
     * Seed it from that category's recommendations once, here, before anything
     * else reads a feature — so the first screen already knows what it may show.
     * A shop that already has a config comes back untouched.
     */
    const active = selected ? await ensureFeatureConfig(selected) : null;

    if (!active) {
      setBusinesses([]);
      setBusiness(null);
      setBranches([]);
      setStaffList([]);
      setStaff(null);
      setSession(stored);
      return;
    }

    const team = teamRows.filter((u) => u.business_id === active.id && !u.deleted_at);
    const brs = branchRows
      .filter((b) => b.business_id === active.id && !b.deleted_at)
      .sort((a, b) => Number(b.is_default) - Number(a.is_default));

    const storedPerson =
      team.find((u) => u.id === stored?.user_role_id) ??
      team.find((u) => u.role === (stored?.role ?? "owner")) ??
      team.find((u) => u.role === "owner") ??
      team[0] ??
      null;

    /**
     * The device remembers who was signed in *last*, not who it was first set up
     * for. If the open session belongs to a colleague (they handed the phone
     * over without signing out), that is who is at the till — and the role badge
     * and every permission check follow them, not the old stored session.
     */
    const deviceForSession = stored?.device_id ?? defaultSession("owner").device_id;
    const openSession = await staffDb.currentSession({
      businessId: active.id,
      deviceId: deviceForSession,
    });
    const me =
      (openSession ? team.find((u) => u.id === openSession.staff_id) : null) ?? storedPerson;

    const br =
      brs.find((b) => b.id === stored?.branch_id) ??
      brs.find((b) => (me?.branch_id ? b.id === me.branch_id : false)) ??
      brs[0] ??
      null;

    const next: DemoSession = {
      business_id: active.id,
      branch_id: br?.id ?? stored?.branch_id ?? "",
      user_role_id: me?.id ?? stored?.user_role_id ?? "",
      role: me?.role ?? stored?.role ?? "owner",
      device_id: stored?.device_id ?? defaultSession("owner").device_id,
      view_as_role: me?.role ?? stored?.role ?? "owner",
    };

    setBusinesses(mine.map((b) => (b.id === active.id ? active : b)));
    setBusiness(active);
    setBranches(brs);
    setStaffList(team);
    setStaff(me);
    setSession(next);

    /**
     * The session on this device.
     *
     * A shop that runs a shared counter phone (`settings.shared_device`) gets no
     * automatic session: the phone sits behind the PIN pad until somebody types
     * theirs, which is the whole point. Every other shop restores the session it
     * had, or opens one for the signed-in person so that the audit trail and the
     * shift always have somebody to point at.
     */
    const device = next.device_id;
    const shared = active.settings?.shared_device === true;
    let open = openSession;
    if (!open && me && !shared) {
      open = await staffDb.startStaffSession({
        businessId: active.id,
        branchId: next.branch_id,
        staff: me,
        deviceId: device,
        startedBy: "auto",
      });
    }
    setActiveSession(open);
    if (stored?.business_id !== next.business_id || stored?.branch_id !== next.branch_id || stored?.user_role_id !== next.user_role_id) {
      await setMeta(SESSION_META_KEY, next);
    }
  }, []);

  React.useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        // A demo phone wipes on load and says so. A real install says nothing on
        // a normal open, and says one line the single time the showroom shop is
        // removed from a device that had nothing else — that is a change a person
        // should not have to discover from a missing screen.
        const retired = await retireSampleShopOnce();
        if (cancelled) return;
        if (retired) {
          toast.success(t("seed.demoRetired"), { description: t("seed.demoRetiredDesc") });
        }
        const seeded = await seedIfNeeded();
        if (cancelled) return;
        // Demo mode wipes on load, so say it out loud. A silent reset looks like
        // the app losing a day's work; one line of copy makes it a feature.
        if (seeded.seeded && FRESH_START_ON_LOAD) {
          toast.success(t("seed.freshStart"), { description: t("seed.freshStartDesc") });
        }
        await load();
        if (cancelled) return;
        setReady(true);
      } catch (e) {
        if (cancelled) return;
        console.error("[hax] session bootstrap failed", e);
        setError(e instanceof Error ? e.message : t("err.localDb"));
        setReady(true);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const persist = React.useCallback(async (next: DemoSession) => {
    setSession(next);
    await setMeta(SESSION_META_KEY, next);
  }, []);

  const refresh = React.useCallback(async () => {
    await load();
  }, [load]);

  const switchBusiness = React.useCallback(
    async (businessId: string) => {
      if (!businessId || businessId === business?.id) return;
      const db = getDb();
      const [brs, team] = await Promise.all([
        db.branches.where("business_id").equals(businessId).toArray(),
        db.users_roles.where("business_id").equals(businessId).toArray(),
      ]);
      // Read the tenant from the database, not from the render-time list: a
      // business created a moment ago (onboarding) is not in that list yet.
      const target = businesses.find((b) => b.id === businessId) ?? (await db.businesses.get(businessId));
      if (!target) {
        toast.error(t("err.businessSwitch"));
        return;
      }
      const sorted = brs
        .filter((b) => !b.deleted_at)
        .sort((a, b) => Number(b.is_default) - Number(a.is_default));
      const me = team.find((u) => u.role === "owner") ?? team[0] ?? null;
      const next: DemoSession = {
        business_id: businessId,
        branch_id: sorted[0]?.id ?? "",
        user_role_id: me?.id ?? "",
        role: me?.role ?? "owner",
        device_id: session?.device_id ?? defaultSession("owner").device_id,
        view_as_role: me?.role ?? "owner",
      };
      await persist(next);
      // Choosing a shop by hand answers the launch question for this tab, so the
      // shell does not then bounce the person to the chooser they just used.
      markLaunchChoice();
      await load();
      toast.success(t("biz.switched", { name: target.name }), {
        description: sorted[0]?.name ?? undefined,
      });
    },
    [business?.id, businesses, load, persist, session?.device_id, t],
  );

  /** The active branch, resolved once, for the session helpers below. */
  const branch = branches.find((b) => b.id === session?.branch_id) ?? branches[0] ?? null;

  const setRole = React.useCallback(
    async (role: UserRole) => {
      const match = staffList.find((u) => u.role === role) ?? null;
      if (!match) {
        toast.error(t("err.permission"), { description: t("deny.generic") });
        return;
      }
      // A role switch is a *session* switch: it is recorded, the previous
      // session closes, and the new one says it came from the switcher rather
      // than from a PIN. The demo switcher and a trusted kiosk share this path.
      if (business?.id) {
        await staffDb.startStaffSession({
          businessId: business.id,
          branchId: match.branch_id ?? branch?.id ?? "",
          staff: match,
          deviceId: session?.device_id ?? null,
          startedBy: "switch",
        });
      }
      const base = session ?? defaultSession(role);
      await persist({
        ...base,
        role,
        view_as_role: role,
        user_role_id: match.id,
        branch_id: match.branch_id ?? base.branch_id,
      });
      setStaff(match);
      toast.success(t("role.signedInAs"), {
        description: t(`role.${role}Desc` as "role.ownerDesc"),
      });
    },
    [business?.id, branch?.id, session, staffList, persist, t],
  );

  const setBranch = React.useCallback(
    async (branchId: string) => {
      const base = session ?? defaultSession("owner");
      const next = { ...base, branch_id: branchId };
      await persist(next);
      const b = branches.find((x) => x.id === branchId);
      if (b) toast.success(b.name, { description: b.address ?? undefined });
    },
    [session, branches, persist],
  );

  const role: UserRole = session?.role ?? "owner";
  const overrides: PermissionOverrides | null = staff?.permission_overrides ?? null;
  /** Role plus this person's own exceptions — one set, every caller uses it. */
  const permissions = React.useMemo(
    () => effectivePermissions(role, overrides),
    // `overrides` is a fresh object only when the staff row itself changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [role, staff?.id, staff?.permission_overrides],
  );
  const pinLocked = business?.settings?.shared_device === true;
  const deviceId = session?.device_id ?? defaultSession("owner").device_id;

  const refreshSession = React.useCallback(async () => {
    if (!business?.id) {
      setActiveSession(null);
      return;
    }
    setActiveSession(await staffDb.currentSession({ businessId: business.id, deviceId }));
  }, [business?.id, deviceId]);

  /**
   * Sign a person in with their own passkey (or a legacy PIN).
   *
   * The secret is checked against the stored hash, which also enforces the
   * per-person attempt lockout, and the session opens in the same step, closing
   * whatever session this device had. The outcome is returned rather than
   * swallowed so the shift gate can show "3 tries left" and a 60-second
   * countdown instead of a single grey toast.
   */
  const signIn = React.useCallback(
    async (staffId: string, secret: string): Promise<SignInResult> => {
      if (!business?.id) return { ok: false, reason: "no_pin", attemptsLeft: 0, secondsLeft: 0, needsUpgrade: false };
      try {
        const person = staffList.find((u) => u.id === staffId) ?? (await getDb().users_roles.get(staffId));
        const outcome = await staffDb.signInWithSecret({
          businessId: business.id,
          branchId: person?.branch_id ?? branch?.id ?? "",
          staffId,
          secret,
          deviceId,
        });
        if (!outcome.ok) {
          return { ...outcome, needsUpgrade: false };
        }
        const fresh = await getDb().users_roles.get(staffId);
        if (!fresh) {
          return { ok: false, reason: "no_pin", attemptsLeft: 0, secondsLeft: 0, needsUpgrade: false };
        }
        const base = session ?? defaultSession(fresh.role);
        await persist({
          ...base,
          role: fresh.role,
          view_as_role: fresh.role,
          user_role_id: fresh.id,
          branch_id: outcome.session.branch_id || base.branch_id,
        });
        setStaff(fresh);
        setActiveSession(outcome.session);
        toast.success(t("rbac.signedInAs", { name: fresh.full_name }), {
          description: outcome.needsUpgrade ? t("rbac.legacyPinUsed") : t(ROLE_META[fresh.role].labelKey),
        });
        return { ok: true, needsUpgrade: outcome.needsUpgrade, sessionId: outcome.session.id };
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("rbac.signInFailed"));
        return { ok: false, reason: "wrong", attemptsLeft: 0, secondsLeft: 0, needsUpgrade: false };
      }
    },
    [business?.id, branch?.id, deviceId, session, persist, staffList, t],
  );

  /** Boolean wrapper kept for the older keypads: true when the person is in. */
  const signInWithPin = React.useCallback(
    async (staffId: string, pin: string): Promise<boolean> => {
      const result = await signIn(staffId, pin);
      return result.ok;
    },
    [signIn],
  );

  /** Quick switch on an unlocked screen: no PIN, but still a session row. */
  const switchStaff = React.useCallback(
    async (staffId: string, startedBy: StaffSession["started_by"] = "switch"): Promise<boolean> => {
      if (!business?.id) return false;
      const person = staffList.find((u) => u.id === staffId) ?? (await getDb().users_roles.get(staffId));
      if (!person || !person.is_active) {
        toast.error(t("rbac.signInFailed"));
        return false;
      }
      const opened = await staffDb.startStaffSession({
        businessId: business.id,
        branchId: person.branch_id ?? branch?.id ?? "",
        staff: person,
        deviceId,
        startedBy,
      });
      const base = session ?? defaultSession(person.role);
      await persist({
        ...base,
        role: person.role,
        view_as_role: person.role,
        user_role_id: person.id,
        branch_id: opened.branch_id || base.branch_id,
      });
      setStaff(person);
      setActiveSession(opened);
      return true;
    },
    [business?.id, branch?.id, deviceId, session, persist, staffList, t],
  );

  const signOutStaff = React.useCallback(async () => {
    if (!business?.id) return;
    await staffDb.endStaffSession({ businessId: business.id, deviceId, reason: "signed_out" });
    setActiveSession(null);
    toast.success(t("rbac.signedOut"));
  }, [business?.id, deviceId, t]);

  /**
   * Manager override. Whoever's PIN is typed is recorded as the approver — the
   * cashier never picks a name from a list.
   */
  const approveWithManagerPin = React.useCallback(
    async (permission: Permission, pin: string, opts?: { reason?: string | null }) => {
      if (!business?.id || !staff) return null;
      try {
        return await staffDb.approveWithPin({
          businessId: business.id,
          branchId: branch?.id ?? "",
          pin,
          permission,
          requestedBy: { id: staff.id, full_name: staff.full_name },
          deviceId,
          sessionId: activeSession?.id ?? null,
          reason: opts?.reason ?? null,
        });
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("rbac.approvalFailed"));
        return null;
      }
    },
    [business?.id, branch?.id, staff, deviceId, activeSession?.id, t],
  );

  const value = React.useMemo<SessionContextValue>(() => {
    const branch = branches.find((b) => b.id === session?.branch_id) ?? branches[0] ?? null;
    return {
      ready,
      error,
      businesses,
      business,
      hasBusiness: businesses.length > 0,
      branches,
      branch,
      staff,
      staffList,
      role,
      session,
      setRole,
      setBranch,
      switchBusiness,
      refresh,
      can: (p) => permissions.has(p),
      permissions,
      activeSession,
      pinLocked,
      signIn,
      signInWithPin,
      switchStaff,
      signOutStaff,
      approveWithManagerPin,
      refreshSession,
      requirePermission: (p) => {
        if (permissions.has(p)) return true;
        toast.error(t("err.permission"), { description: denialMessage(p, t) });
        return false;
      },
    };
  }, [
    ready, error, businesses, business, branches, session, staff, staffList, role,
    permissions, activeSession, pinLocked, signIn, signInWithPin, switchStaff, signOutStaff,
    approveWithManagerPin, refreshSession,
    setRole, setBranch, switchBusiness, refresh, t,
  ]);

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession() {
  const ctx = React.useContext(SessionContext);
  if (!ctx) throw new Error("useSession must be used inside <SessionProvider>");
  return ctx;
}

/** Convenience for data hooks: the two ids every query must be scoped by. */
export function useTenantScope(): { businessId: string | undefined; branchId: string | undefined } {
  const { business, branch } = useSession();
  return { businessId: business?.id, branchId: branch?.id };
}
