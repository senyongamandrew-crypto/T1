"use client";

/**
 * Platform guardrail provider.
 *
 * Sits under the session provider (it needs to know which shop is open) and
 * above every screen. On boot it reads the platform mirrors, computes one
 * `PlatformAccess`, and stores it in the synchronous snapshot that the write
 * guard reads.
 *
 * It deliberately does not block rendering — the shell decides what to show.
 * That keeps the provider honest: it reports state, it does not police the DOM.
 */
import * as React from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { toast } from "sonner";
import { getDb } from "@/lib/db";
import {
  ensurePlatformDefaults,
  getPlatformConfig,
  getSubscription,
  logHealth,
  pendingRenewals,
  requestSubscriptionRenewal,
} from "@/lib/db/platform";
import { evaluateAccess, APP_VERSION, type PlatformAccess } from "@/lib/platform/access";
import { leaveEmergencyTill, setPlatformSnapshot } from "@/lib/platform/state";
import { useSession } from "@/components/providers/session-provider";
import { useI18n } from "@/lib/i18n/provider";
import type { BillingMethod, BusinessSubscription, PlatformConfig, SubscriptionPayment } from "@/types/domain";

type PlatformContextValue = {
  ready: boolean;
  access: PlatformAccess;
  config: PlatformConfig | null;
  subscription: BusinessSubscription | null;
  /** Renewal requests waiting for the platform to confirm the money. */
  pending: SubscriptionPayment[];
  /** Re-read the mirrors (after a sync, or from the lock screen's "try again"). */
  refresh: () => Promise<void>;
  /** Ask to renew; the row lands as pending, server-confirmed later. */
  renew: (method: BillingMethod, phone: string | null) => Promise<SubscriptionPayment | null>;
  /** Report a failure to the platform (crash, conflict, webhook). */
  report: (summary: string, opts?: { severity?: "warning" | "critical"; detail?: Record<string, unknown> }) => Promise<void>;
};

const PlatformContext = React.createContext<PlatformContextValue | null>(null);

export function PlatformProvider({ children }: { children: React.ReactNode }) {
  const { ready: sessionReady, business, session } = useSession();
  const { t } = useI18n();
  const [booted, setBooted] = React.useState(false);
  const [nonce, setNonce] = React.useState(0);

  // Defaults first, so a brand-new device has a config row before it asks.
  React.useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        await ensurePlatformDefaults();
      } finally {
        if (!cancelled) setBooted(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Live rows: a sync that flips maintenance mode re-renders the shell at once.
  const rows = useLiveQuery(
    async () => {
      if (!sessionReady || !business) return { config: null, sub: null };
      const db = getDb();
      const [config, sub] = await Promise.all([
        db.platform_config.get("platform"),
        getSubscription(business.id),
      ]);
      return { config: config ?? null, sub: sub ?? null };
    },
    [sessionReady, business?.id, nonce],
    { config: null, sub: null },
  );

  const pending = useLiveQuery(
    async () => (business ? pendingRenewals(business.id) : []),
    [business?.id, nonce],
    [] as SubscriptionPayment[],
  );

  // Recompute exactly once per (config, subscription, business) change.
  const access = React.useMemo(
    () =>
      evaluateAccess({
        config: rows?.config ?? null,
        subscription: rows?.sub ?? null,
        business,
        appVersion: APP_VERSION,
      }),
    [rows?.config, rows?.sub, business],
  );

  React.useEffect(() => {
    setPlatformSnapshot(access);
  }, [access]);

  // Leaving maintenance releases the emergency till: the escape hatch is for a
  // window, not a mode.
  React.useEffect(() => {
    if (!access.maintenance.active) leaveEmergencyTill();
  }, [access.maintenance.active]);

  const refresh = React.useCallback(async () => {
    setNonce((n) => n + 1);
  }, []);

  const renew = React.useCallback(
    async (method: BillingMethod, phone: string | null) => {
      if (!business) return null;
      try {
        const row = await requestSubscriptionRenewal({
          business_id: business.id,
          method,
          phone,
          requested_by: session?.user_role_id ?? null,
        });
        toast.success(t("platform.renewQueued"), {
          description: t("platform.renewQueuedBody", { amount: String(row.amount_ugx) }),
        });
        await refresh();
        return row;
      } catch (err) {
        const code = err instanceof Error ? err.message : "";
        toast.error(code === "platform:no_fee" ? t("platform.noFee") : t("err.generic"), {
          description: t("platform.renewFailed"),
        });
        return null;
      }
    },
    [business, refresh, session?.user_role_id, t],
  );

  const report = React.useCallback(
    async (summary: string, opts: { severity?: "warning" | "critical"; detail?: Record<string, unknown> } = {}) => {
      try {
        await logHealth({
          business_id: business?.id ?? null,
          device_id: session?.device_id ?? null,
          severity: opts.severity ?? "warning",
          summary,
          detail: opts.detail ?? null,
        });
      } catch {
        // Reporting a failure must never itself become a visible failure.
      }
    },
    [business?.id, session?.device_id],
  );

  const value = React.useMemo<PlatformContextValue>(
    () => ({
      ready: booted && sessionReady,
      access,
      config: rows?.config ?? null,
      subscription: rows?.sub ?? null,
      pending: pending ?? [],
      refresh,
      renew,
      report,
    }),
    [booted, sessionReady, access, rows?.config, rows?.sub, pending, refresh, renew, report],
  );

  return <PlatformContext.Provider value={value}>{children}</PlatformContext.Provider>;
}

export function usePlatform(): PlatformContextValue {
  const ctx = React.useContext(PlatformContext);
  if (!ctx) throw new Error("usePlatform must be used inside <PlatformProvider>");
  return ctx;
}

/** Convenience for the rare component that only needs the state word. */
export function useAccessState() {
  return usePlatform().access.state;
}

/** Re-exported so the shell and the settings card read one source. */
export { getPlatformConfig };
