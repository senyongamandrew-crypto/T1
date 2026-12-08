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
import type { Permission, UserRole } from "@/lib/domain";
import { can as canDo, denialMessage } from "@/lib/rbac";
import type { Branch, Business, UserRoleRecord } from "@/types/domain";
import { getDb, getMeta, setMeta } from "@/lib/db";
import { SESSION_META_KEY, defaultSession, seedIfNeeded, type DemoSession } from "@/lib/db/seed";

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
  /** Role-aware permission check. */
  can: (permission: Permission) => boolean;
  /** Same, but toasts a clear denial message when the role is not allowed. */
  requirePermission: (permission: Permission) => boolean;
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

    const active = mine.find((b) => b.id === stored?.business_id) ?? mine[0] ?? null;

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

    const me =
      team.find((u) => u.id === stored?.user_role_id) ??
      team.find((u) => u.role === (stored?.role ?? "owner")) ??
      team.find((u) => u.role === "owner") ??
      team[0] ??
      null;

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

    setBusinesses(mine);
    setBusiness(active);
    setBranches(brs);
    setStaffList(team);
    setStaff(me);
    setSession(next);
    if (stored?.business_id !== next.business_id || stored?.branch_id !== next.branch_id || stored?.user_role_id !== next.user_role_id) {
      await setMeta(SESSION_META_KEY, next);
    }
  }, []);

  React.useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        await seedIfNeeded();
        if (cancelled) return;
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
      await load();
      toast.success(t("biz.switched", { name: target.name }), {
        description: sorted[0]?.name ?? undefined,
      });
    },
    [business?.id, businesses, load, persist, session?.device_id, t],
  );

  const setRole = React.useCallback(
    async (role: UserRole) => {
      const match = staffList.find((u) => u.role === role) ?? null;
      if (!match) {
        toast.error(t("err.permission"), { description: t("deny.generic") });
        return;
      }
      const base = session ?? defaultSession(role);
      const next: DemoSession = {
        ...base,
        role,
        view_as_role: role,
        user_role_id: match.id,
        branch_id: match.branch_id ?? base.branch_id,
      };
      await persist(next);
      setStaff(match);
      toast.success(t("role.signedInAs"), {
        description: t(`role.${role}Desc` as "role.ownerDesc"),
      });
    },
    [session, staffList, persist, t],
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
      can: (p) => canDo(role, p),
      requirePermission: (p) => {
        if (canDo(role, p)) return true;
        toast.error(t("err.permission"), { description: denialMessage(p, t) });
        return false;
      },
    };
  }, [
    ready, error, businesses, business, branches, session, staff, staffList, role,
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
