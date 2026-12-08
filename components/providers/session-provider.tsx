"use client";

import * as React from "react";
import { toast } from "sonner";
import { useI18n } from "@/lib/i18n/provider";
import type { Permission, UserRole } from "@/lib/domain";
import { can as canDo, denialMessage } from "@/lib/rbac";
import type { Branch, Business, UserRoleRecord } from "@/types/domain";
import { getDb, getMeta, setMeta } from "@/lib/db";
import {
  SESSION_META_KEY,
  defaultSession,
  seedIfNeeded,
  type DemoSession,
} from "@/lib/db/seed";

type SessionContextValue = {
  ready: boolean;
  error: string | null;
  business: Business | null;
  branches: Branch[];
  branch: Branch | null;
  staff: UserRoleRecord | null;
  staffList: UserRoleRecord[];
  role: UserRole;
  session: DemoSession | null;
  setRole: (role: UserRole) => Promise<void>;
  setBranch: (branchId: string) => Promise<void>;
  /** Role-aware permission check. */
  can: (permission: Permission) => boolean;
  /** Same, but toasts a clear denial message when the role is not allowed. */
  requirePermission: (permission: Permission) => boolean;
};

const SessionContext = React.createContext<SessionContextValue | null>(null);

const ROLE_STAFF_ID: Record<UserRole, string> = {
  owner: "usr_owner",
  manager: "usr_manager",
  cashier: "usr_cashier_brian",
};

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const { t } = useI18n();
  const [ready, setReady] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [session, setSession] = React.useState<DemoSession | null>(null);
  const [business, setBusiness] = React.useState<Business | null>(null);
  const [branches, setBranches] = React.useState<Branch[]>([]);
  const [staffList, setStaffList] = React.useState<UserRoleRecord[]>([]);
  const [staff, setStaff] = React.useState<UserRoleRecord | null>(null);

  React.useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        await seedIfNeeded();
        const db = getDb();
        const stored = (await getMeta<DemoSession>(SESSION_META_KEY)) ?? defaultSession("owner");
        const [biz, brs, team] = await Promise.all([
          db.businesses.toCollection().first(),
          db.branches.toArray(),
          db.users_roles.toArray(),
        ]);
        if (cancelled) return;
        const sorted = [...brs].sort((a, b) => Number(b.is_default) - Number(a.is_default));
        setBusiness(biz ?? null);
        setBranches(sorted);
        setStaffList(team);
        setSession(stored);
        setStaff(team.find((u) => u.id === ROLE_STAFF_ID[stored.role]) ?? null);
        setReady(true);
      } catch (e) {
        if (cancelled) return;
        console.error("[hax] session bootstrap failed", e);
        setError(e instanceof Error ? e.message : "Could not open local database");
        setReady(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const persist = React.useCallback(async (next: DemoSession) => {
    setSession(next);
    await setMeta(SESSION_META_KEY, next);
  }, []);

  const setRole = React.useCallback(
    async (role: UserRole) => {
      const base = session ?? defaultSession(role);
      const next: DemoSession = {
        ...base,
        role,
        view_as_role: role,
        user_role_id: ROLE_STAFF_ID[role],
        // Cashiers are locked to the Kikuubo counter for the demo.
        branch_id: role === "cashier" ? "br_kikuubo" : base.branch_id,
      };
      await persist(next);
      const match = staffList.find((u) => u.id === ROLE_STAFF_ID[role]) ?? null;
      setStaff(match);
      toast.success(`Viewing as ${match?.full_name ?? role}`, {
        description:
          role === "cashier"
            ? "Cost prices, profit totals and voids are now hidden."
            : role === "manager"
              ? "Branch operations unlocked. Owner-only profit stays hidden."
              : "Full access, including net profit and audit trail.",
      });
    },
    [session, staffList, persist],
  );

  const setBranch = React.useCallback(
    async (branchId: string) => {
      const base = session ?? defaultSession("owner");
      const next = { ...base, branch_id: branchId };
      await persist(next);
      const b = branches.find((x) => x.id === branchId);
      if (b) toast.success(`Switched to ${b.name}`, { description: b.address ?? undefined });
    },
    [session, branches, persist],
  );

  const role: UserRole = session?.role ?? "owner";

  const value = React.useMemo<SessionContextValue>(() => {
    const branch = branches.find((b) => b.id === session?.branch_id) ?? branches[0] ?? null;
    return {
      ready,
      error,
      business,
      branches,
      branch,
      staff,
      staffList,
      role,
      session,
      setRole,
      setBranch,
      can: (p) => canDo(role, p),
      requirePermission: (p) => {
        if (canDo(role, p)) return true;
        toast.error(t("err.permission"), { description: denialMessage(p) });
        return false;
      },
    };
  }, [ready, error, business, branches, session, staff, staffList, role, setRole, setBranch]);

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession() {
  const ctx = React.useContext(SessionContext);
  if (!ctx) throw new Error("useSession must be used inside <SessionProvider>");
  return ctx;
}
