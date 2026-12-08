"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ChevronRight, RefreshCw, Settings } from "lucide-react";
import { useSession } from "@/components/providers/session-provider";
import { useSync } from "@/components/providers/sync-provider";
import { useI18n } from "@/lib/i18n/provider";
import { useFormat } from "@/lib/i18n/format";
import { useNavBadges } from "@/lib/hooks/use-shop";

import { cn, initialsOf } from "@/lib/utils";
import { NAV_ITEMS } from "./nav-items";
import { BusinessSwitcher } from "./business-switcher";
import { LanguagePicker } from "./language-picker";
import { RoleBadge } from "./role-badge";

export function SideNav() {
  const pathname = usePathname();
  const { t } = useI18n();
  const fmt = useFormat();
  const { business, branch, can, role, staff } = useSession();
  const badges = useNavBadges(business?.id, branch?.id);
  const { pending, conflicts, online, syncing, syncNow, lastSyncedAt } = useSync();

  const statusLabel = !online
    ? t("sync.offline")
    : conflicts > 0
      ? t("sync.conflict", { count: conflicts })
      : pending > 0
        ? t("sync.pending", { count: pending })
        : t("sync.synced");

  const statusTone = !online
    ? "text-muted-foreground"
    : conflicts > 0
      ? "text-destructive"
      : pending > 0
        ? "text-warning"
        : "text-success";

  return (
    <aside className="fixed inset-y-0 left-0 z-40 hidden w-[272px] flex-col border-r border-sidebar-border bg-sidebar lg:flex">
      {/* Brand + tenant switcher */}
      <div className="border-b border-sidebar-border px-3 py-3">
        <div className="mb-2 flex items-center justify-between px-1.5">
          <div className="flex items-baseline gap-1.5">
            <span className="font-display text-[21px] font-bold tracking-tight text-sidebar-foreground">hax</span>
            <span className="text-[9px] font-bold uppercase tracking-[0.2em] text-sidebar-muted">
              {t("common.tagline")}
            </span>
          </div>
          <span className="flex items-center gap-1 rounded bg-brand/15 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-[#7a5300] dark:text-brand">
            v1
          </span>
        </div>
        <BusinessSwitcher />
      </div>

      {/* Navigation */}
      <nav aria-label={t("nav.primary")} className="flex-1 overflow-y-auto px-3 py-4">
        <div className="hax-eyebrow mb-2 px-2.5">{t("nav.primary")}</div>
        <ul className="space-y-1">
          {NAV_ITEMS.filter((item) => can(item.permission)).map((item) => {
            const active = pathname.startsWith(item.href);
            const allowed = can(item.permission);
            const Icon = item.icon;
            const badge =
              item.badge === "lowStock"
                ? badges.lowStock
                : item.badge === "overdueCredit"
                  ? badges.overdueCredit
                  : 0;

            return (
              <li key={item.key}>
                <Link
                  href={allowed ? item.href : "#"}
                  aria-current={active ? "page" : undefined}
                  aria-disabled={!allowed}
                  onClick={(e) => {
                    if (!allowed) e.preventDefault();
                  }}
                  title={!allowed ? t("common.notAllowed") : undefined}
                  className={cn(
                    "group relative flex items-center gap-3 rounded-xl px-2.5 py-2.5 text-sm transition-colors",
                    active
                      ? "bg-brand/15 font-bold text-sidebar-foreground"
                      : "font-semibold text-sidebar-foreground/75 hover:bg-muted/70 hover:text-sidebar-foreground",
                    !allowed && "cursor-not-allowed opacity-40",
                  )}
                >
                  {active && (
                    <span className="absolute inset-y-2 left-0 w-[3px] rounded-r-full bg-brand" />
                  )}
                  <span
                    className={cn(
                      "flex size-8 shrink-0 items-center justify-center rounded-lg transition-colors",
                      active ? "bg-brand text-brand-foreground" : "bg-muted text-foreground/70 group-hover:text-foreground",
                    )}
                  >
                    <Icon className="size-[18px]" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate leading-tight">{t(item.labelKey)}</span>
                    <span className="mt-0.5 block truncate text-[11px] font-medium leading-tight text-sidebar-muted">
                      {t(item.descKey)}
                    </span>
                  </span>
                  {badge > 0 && (
                    <span className="flex min-w-[20px] items-center justify-center rounded-full bg-destructive/12 px-1.5 py-0.5 text-[10px] font-bold text-destructive">
                      {badge}
                    </span>
                  )}
                  {active && <ChevronRight className="size-3.5 text-sidebar-muted" />}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>

      {/* Sync card */}
      <div className="mx-3 mb-2 rounded-xl border border-sidebar-border bg-background/60 p-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="relative flex size-2">
              <span
                className={cn(
                  "absolute inline-flex size-2 rounded-full",
                  online ? (conflicts ? "bg-destructive" : pending ? "bg-warning" : "bg-success") : "bg-muted-foreground",
                  (syncing || pending > 0) && online && "animate-ping opacity-60",
                )}
              />
              <span
                className={cn(
                  "relative inline-flex size-2 rounded-full",
                  online ? (conflicts ? "bg-destructive" : pending ? "bg-warning" : "bg-success") : "bg-muted-foreground",
                )}
              />
            </span>
            <span className={cn("text-[12px] font-bold", statusTone)}>{statusLabel}</span>
          </div>
          <button
            type="button"
            onClick={() => void syncNow()}
            disabled={!online || syncing}
            aria-label={t("sync.syncNow")}
            className="flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40"
          >
            <RefreshCw className={cn("size-3.5", syncing && "animate-spin")} />
          </button>
        </div>
        <p className="mt-1.5 text-[10px] leading-snug text-sidebar-muted">
          {t("sync.lastSynced")}: {lastSyncedAt ? fmt.ago(lastSyncedAt) : t("sync.never")}
        </p>
      </div>

      {/* User */}
      <div className="border-t border-sidebar-border p-3">
        <div className="flex items-center gap-2.5">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-ink font-display text-[12px] font-bold text-background">
            {initialsOf(staff?.full_name ?? "Hax")}
          </span>
          <div className="min-w-0 flex-1">
            <div className="truncate text-[12.5px] font-bold leading-tight">{staff?.full_name ?? "—"}</div>
            <div className="mt-1">
              <RoleBadge role={role} label={t(`role.${role}` as "role.owner")} />
            </div>
          </div>
          <Link
            href="/settings"
            aria-label={t("settings.title")}
            className="flex size-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <Settings className="size-4" />
          </Link>
        </div>
        <div className="mt-2.5 flex items-center justify-between">
          <LanguagePicker />
          <span className="text-[10px] font-medium text-sidebar-muted">UGX · Africa/Kampala</span>
        </div>
      </div>
    </aside>
  );
}
