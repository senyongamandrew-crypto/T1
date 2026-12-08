"use client";

import * as React from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { useI18n } from "@/lib/i18n/provider";
import { toast } from "sonner";
import { getDb, getMeta } from "@/lib/db";
import { drainQueue } from "@/lib/db/sync";

type SyncContextValue = {
  online: boolean;
  /** A drain is currently in flight. */
  syncing: boolean;
  pending: number;
  conflicts: number;
  failed: number;
  lastSyncedAt: string | null;
  syncNow: () => Promise<void>;
  /** Force the demo into offline mode (useful to show the queue working). */
  simulateOffline: boolean;
  toggleSimulateOffline: () => void;
};

const SyncContext = React.createContext<SyncContextValue | null>(null);

export function SyncProvider({ children }: { children: React.ReactNode }) {
  const { t } = useI18n();
  const [online, setOnline] = React.useState(true);
  const [simulateOffline, setSimulateOffline] = React.useState(false);
  const [syncing, setSyncing] = React.useState(false);
  const [lastSyncedAt, setLastSyncedAt] = React.useState<string | null>(null);

  const counts = useLiveQuery(async () => {
    const db = getDb();
    const [pending, conflicts, failed] = await Promise.all([
      db.outbox.where("status").equals("pending").count(),
      db.outbox.where("status").equals("conflict").count(),
      db.outbox.where("status").equals("failed").count(),
    ]);
    const last = await getMeta<string>("last_sync_at");
    return { pending, conflicts, failed, last: last ?? null };
  }, [], { pending: 0, conflicts: 0, failed: 0, last: null });

  React.useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);

  React.useEffect(() => {
    if (counts?.last) setLastSyncedAt(counts.last);
  }, [counts?.last]);

  const effectiveOnline = online && !simulateOffline;

  const syncNow = React.useCallback(
    async (opts: { silent?: boolean } = {}) => {
      if (!effectiveOnline) {
        if (!opts.silent) {
          toast.error(t("sync.stillOffline"), {
            description: "Sales stay safe on this phone and upload when the network returns.",
          });
        }
        return;
      }
      setSyncing(true);
      try {
        const result = await drainQueue();
        const last = await getMeta<string>("last_sync_at");
        setLastSyncedAt(last ?? new Date().toISOString());
        if (!opts.silent) {
          if (result.conflicts > 0) {
            toast.warning(`${result.conflicts} conflict needs review`, {
              description: "Open the sync badge to decide which version of the sale wins.",
            });
          } else if (result.synced > 0) {
            toast.success(`Synced ${result.synced} change${result.synced === 1 ? "" : "s"}`, {
              description: "Server and this phone now match.",
            });
          } else {
            toast.success(t("sync.alreadyThere"));
          }
        }
      } catch (e) {
        console.error("[hax] sync failed", e);
        if (!opts.silent) toast.error(t("sync.failedTitle"), { description: t("sync.retryAuto") });
      } finally {
        setSyncing(false);
      }
    },
    [effectiveOnline],
  );

  // Drain when the device comes back online — the important real-world case.
  // (No mount drain and no timer: queued work should stay visible in the badge
  // until someone acts, which is also what a shopkeeper expects.)
  const wasOffline = React.useRef(false);
  React.useEffect(() => {
    if (!effectiveOnline) {
      wasOffline.current = true;
      return;
    }
    if (wasOffline.current) {
      wasOffline.current = false;
      const id = setTimeout(() => void syncNow({ silent: true }), 900);
      return () => clearTimeout(id);
    }
  }, [effectiveOnline, syncNow]);

  const value = React.useMemo<SyncContextValue>(
    () => ({
      online: effectiveOnline,
      syncing,
      pending: counts?.pending ?? 0,
      conflicts: counts?.conflicts ?? 0,
      failed: counts?.failed ?? 0,
      lastSyncedAt,
      syncNow: () => syncNow(),
      simulateOffline,
      toggleSimulateOffline: () =>
        setSimulateOffline((v) => {
          const next = !v;
          if (!next) toast.success(t("sync.backOnline"), { description: t("sync.drainQueue") });
          else toast.info(t("sync.offlineOn"), { description: t("sync.offlineNote") });
          return next;
        }),
    }),
    [effectiveOnline, syncing, counts, lastSyncedAt, syncNow, simulateOffline],
  );

  return <SyncContext.Provider value={value}>{children}</SyncContext.Provider>;
}

export function useSync() {
  const ctx = React.useContext(SyncContext);
  if (!ctx) throw new Error("useSync must be used inside <SyncProvider>");
  return ctx;
}
