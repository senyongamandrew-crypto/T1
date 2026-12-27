"use client";

import * as React from "react";
import { useLiveQuery } from "dexie-react-hooks";
import {
  AlertTriangle, CheckCircle2, Cloud, CloudOff, Loader2, RefreshCw, Smartphone, Trash2, WifiOff,
} from "lucide-react";
import { toast } from "sonner";
import { useSync } from "@/components/providers/sync-provider";
import { useI18n } from "@/lib/i18n/provider";
import { useFormat } from "@/lib/i18n/format";
import { useSession } from "@/components/providers/session-provider";
import { getDb } from "@/lib/db";
import { discardConflict, retryOp } from "@/lib/db/sync";

import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog";
import { Separator } from "@/components/ui/separator";

type SyncState = "offline" | "syncing" | "conflict" | "pending" | "synced";

function useSyncState(): SyncState {
  const { online, syncing, conflicts, pending } = useSync();
  if (!online) return "offline";
  if (syncing) return "syncing";
  if (conflicts > 0) return "conflict";
  if (pending > 0) return "pending";
  return "synced";
}

const STATE_STYLE: Record<SyncState, { dot: string; text: string; ring: string; label: string }> = {
  synced: { dot: "bg-success", text: "text-success", ring: "border-success/30 bg-success/8", label: "sync.synced" },
  pending: { dot: "bg-warning", text: "text-warning", ring: "border-warning/35 bg-warning/8", label: "sync.pending" },
  syncing: { dot: "bg-info", text: "text-info", ring: "border-info/30 bg-info/8", label: "sync.syncing" },
  conflict: { dot: "bg-destructive", text: "text-destructive", ring: "border-destructive/35 bg-destructive/8", label: "sync.conflict" },
  offline: { dot: "bg-muted-foreground", text: "text-muted-foreground", ring: "border-border bg-muted/60", label: "sync.offline" },
};

export function SyncIndicator({ compact = false }: { compact?: boolean }) {
  const { pending, conflicts } = useSync();
  const state = useSyncState();
  const { t } = useI18n();
  const style = STATE_STYLE[state];

  const count = state === "conflict" ? conflicts : state === "pending" ? pending : 0;
  const label =
    state === "pending" || state === "conflict"
      ? t(style.label as "sync.pending", { count })
      : t(style.label as "sync.synced");

  if (compact) {
    // The masthead version is an icon and, only when there is work, a number.
    // A "0" badge beside a cloud is a control that looks broken; when the queue
    // is empty the icon alone says everything, so the count disappears with it.
    const Icon =
      state === "syncing" ? Loader2 : state === "offline" ? CloudOff : state === "conflict" ? AlertTriangle : Cloud;
    return (
      <Dialog>
        <DialogTrigger asChild>
          <button
            type="button"
            aria-label={`${t("sync.queue")}: ${label}`}
            className={cn(
              "relative flex size-10 items-center justify-center rounded-lg transition-colors",
              "hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              style.text,
            )}
          >
            <Icon className={cn("size-[19px]", state === "syncing" && "animate-spin")} />
            {count > 0 && (
              <span className="tabular absolute right-1 top-1 flex min-w-[15px] items-center justify-center rounded bg-destructive px-1 text-[9px] font-bold leading-[14px] text-destructive-foreground">
                {count > 9 ? "9+" : count}
              </span>
            )}
            <span className="sr-only">{label}</span>
          </button>
        </DialogTrigger>
        <SyncSheet />
      </Dialog>
    );
  }

  return (
    <Dialog>
      <DialogTrigger asChild>
        <button
          type="button"
          aria-label={`${t("sync.queue")}: ${label}`}
          className={cn(
            "inline-flex h-10 items-center gap-1.5 rounded-lg border px-2 text-[11px] font-bold transition-colors",
            style.ring,
            style.text,
            "hover:brightness-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          )}
        >
          <span className="relative flex size-2.5 items-center justify-center">
            {state === "syncing" ? (
              <Loader2 className="size-3 animate-spin" />
            ) : state === "offline" ? (
              <CloudOff className="size-3" />
            ) : state === "conflict" ? (
              <AlertTriangle className="size-3" />
            ) : (
              <span className={cn("inline-flex size-2 rounded-full", style.dot)} />
            )}
          </span>
          <span className="whitespace-nowrap">{label}</span>
        </button>
      </DialogTrigger>
      <SyncSheet />
    </Dialog>
  );
}

function SyncSheet() {
  const { t } = useI18n();
  const fmt = useFormat();
  const { business, can } = useSession();
  // Discarding queued work is a manager's call; anyone can re-push.
  const canDiscard = can("report.view");
  const [busyOp, setBusyOp] = React.useState<string | null>(null);
  const {
    online, syncing, pending, conflicts, failed, lastSyncedAt, syncNow, simulateOffline, toggleSimulateOffline,
  } = useSync();

  // Only this shop's queued work — another tenant's ops are not our business.
  const queue = useLiveQuery(
    async () => {
      if (!business?.id) return [];
      const rows = await getDb().outbox.where("business_id").equals(business.id).toArray();
      return rows.sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 6);
    },
    [business?.id],
    [],
  );

  const state = useSyncState();

  return (
    <DialogContent className="max-w-md">
      <DialogHeader>
        <DialogTitle>{t("sync.queue")}</DialogTitle>
        <DialogDescription>
          {online ? t("sync.allGood") : t("sync.offlineHint")}
        </DialogDescription>
      </DialogHeader>

      <div className="mt-4 grid grid-cols-3 gap-2">
        <Stat label={t("sync.pendingShort")} value={pending} tone={pending ? "warning" : "default"} />
        <Stat label={t("sync.conflictsShort")} value={conflicts} tone={conflicts ? "danger" : "default"} />
        <Stat label={t("sync.lastSynced")} value={lastSyncedAt ? fmt.ago(lastSyncedAt) : t("sync.never")} tone="default" small />
      </div>

      <div className="mt-4 rounded-lg border bg-muted/40 p-3">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <Smartphone className="mt-0.5 size-4 text-muted-foreground" />
            <div>
              <div className="text-[13px] font-semibold">{t("sync.phoneKeepsTitle")}</div>
              <p className="mt-0.5 text-xs leading-snug text-muted-foreground">
                {t("sync.phoneKeepsBody")}
              </p>
            </div>
          </div>
        </div>
      </div>

      <div className="mt-4">
        <div className="hax-eyebrow mb-2">{t("sync.queuedChanges")}</div>
        <ul className="space-y-1.5">
          {queue.length === 0 && (
            <li className="rounded-lg border border-dashed p-3 text-center text-xs text-muted-foreground">
              {t("sync.queueEmpty")}
            </li>
          )}
          {queue.map((op) => {
            const stuck = op.status === "conflict" || op.status === "failed";
            return (
              <li key={op.id} className="rounded-lg border bg-card px-2.5 py-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate text-[13px] font-semibold">
                      {op.entity.replace(/_/g, " ")} · {op.entity_id.slice(0, 14)}
                    </div>
                    <div className="text-[11px] text-muted-foreground">
                      {fmt.ago(op.created_at)} · {op.attempts}×
                    </div>
                  </div>
                  <StatusChip status={op.status} />
                </div>

                {op.last_error && stuck && (
                  <p className="mt-1.5 rounded bg-destructive/6 px-1.5 py-1 text-[10.5px] leading-snug text-destructive">
                    {op.last_error}
                  </p>
                )}

                {stuck && (
                  <div className="mt-1.5 flex items-center gap-1.5">
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-8 gap-1 px-2 text-[10.5px]"
                      disabled={busyOp === op.id}
                      onClick={async () => {
                        setBusyOp(op.id);
                        await retryOp(op.id);
                        setBusyOp(null);
                        toast.success(t("sync.requeued"), { description: op.entity.replace(/_/g, " ") });
                      }}
                    >
                      <RefreshCw className="size-3" />
                      {t("sync.pushAgain")}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-8 gap-1 px-2 text-[10.5px] text-muted-foreground hover:text-destructive"
                      disabled={!canDiscard || busyOp === op.id}
                      title={canDiscard ? undefined : t("deny.settings.manage")}
                      onClick={async () => {
                        setBusyOp(op.id);
                        await discardConflict(op.id);
                        setBusyOp(null);
                        toast.success(t("sync.discarded"), { description: op.entity.replace(/_/g, " ") });
                      }}
                    >
                      <Trash2 className="size-3" />
                      {t("sync.discard")}
                    </Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </div>

      {state === "conflict" && (
        <div className="mt-3 flex gap-2 rounded-lg border border-destructive/30 bg-destructive/8 p-3 text-xs leading-snug text-destructive">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          <span>
            {t("sync.conflictExplain")}
          </span>
        </div>
      )}

      <Separator className="my-4" />

      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <WifiOff className="size-4 text-muted-foreground" />
          <div>
            <div className="text-[13px] font-semibold">{t("sync.demoForce")}</div>
            <div className="text-[11px] text-muted-foreground">{t("sync.demoForceHint")}</div>
          </div>
        </div>
        <Switch checked={simulateOffline} onCheckedChange={toggleSimulateOffline} aria-label={t("sync.forceOffline")} />
      </div>

      <DialogFooter>
        <Button variant="outline" onClick={() => void syncNow()} disabled={!online || syncing}>
          {syncing ? <Loader2 className="animate-spin" /> : <RefreshCw />}
          {t("sync.syncNow")}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}

function Stat({
  label, value, tone, small,
}: {
  label: string; value: string | number; tone: "default" | "warning" | "danger"; small?: boolean;
}) {
  const toneClass =
    tone === "warning" ? "text-warning" : tone === "danger" ? "text-destructive" : "text-foreground";
  return (
    <div className="rounded-lg border bg-card p-2.5">
      <div className={cn("font-display font-bold leading-none tabular", small ? "text-[13px]" : "text-xl", toneClass)}>
        {value}
      </div>
      <div className="mt-1 line-clamp-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
        {label}
      </div>
    </div>
  );
}

function StatusChip({ status }: { status: "pending" | "synced" | "conflict" | "failed" }) {
  const { t } = useI18n();
  const map = {
    pending: { cls: "bg-warning/12 text-warning", icon: Loader2, key: "sync.status.pending" },
    synced: { cls: "bg-success/12 text-success", icon: CheckCircle2, key: "sync.status.synced" },
    conflict: { cls: "bg-destructive/12 text-destructive", icon: AlertTriangle, key: "sync.status.conflict" },
    failed: { cls: "bg-muted text-muted-foreground", icon: CloudOff, key: "sync.status.failed" },
  } as const;
  const { cls, icon: Icon, key } = map[status];
  return (
    <span className={cn("inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-bold uppercase", cls)}>
      <Icon className="size-3" />
      {t(key)}
    </span>
  );
}
