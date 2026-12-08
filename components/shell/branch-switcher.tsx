"use client";

import * as React from "react";
import Link from "next/link";
import { Building2, Check, ChevronDown, MapPin, Settings2, Store } from "lucide-react";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel,
  DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useSession } from "@/components/providers/session-provider";
import { useI18n } from "@/lib/i18n/provider";
import { BrandMark } from "./brand-mark";
import { RoleBadge } from "./role-badge";
import { cn } from "@/lib/utils";

export function BranchSwitcher({ compact = false }: { compact?: boolean }) {
  const { business, branches, branch, role, setBranch, ready } = useSession();
  const { t } = useI18n();

  const roleLabel = t(`role.${role}` as "role.owner");

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className={cn(
            "group flex min-w-0 items-center gap-2.5 rounded-xl py-1 pr-1 text-left transition-colors",
            "hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          )}
          aria-label={`${t("common.business")}: ${business?.name ?? ""}`}
        >
          <BrandMark size={compact ? 32 : 36} />
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1">
              <span className="truncate text-[13px] font-bold leading-tight tracking-tight sm:text-sm">
                {ready ? (business?.name ?? "—") : <span className="inline-block h-3.5 w-32 rounded bg-muted align-middle" />}
              </span>
              <ChevronDown className="size-3.5 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-180" />
            </span>
            <span className="mt-0.5 flex items-center gap-1.5 text-[11px] leading-none text-muted-foreground">
              <Store className="size-3 shrink-0" />
              <span className="truncate font-medium">{branch?.name ?? "—"}</span>
              <span className="size-[3px] shrink-0 rounded-full bg-brand" />
              <span className="shrink-0 font-semibold text-foreground">{roleLabel}</span>
            </span>
          </span>
        </button>
      </DropdownMenuTrigger>

      <DropdownMenuContent align="start" className="w-[19rem]">
        <div className="flex items-center gap-2.5 rounded-lg bg-muted/60 p-2.5">
          <span className="flex size-9 items-center justify-center rounded-lg bg-card text-lg shadow-sm">
            {business?.logo_emoji ?? "🏪"}
          </span>
          <div className="min-w-0">
            <div className="truncate text-[13px] font-bold">{business?.name ?? "—"}</div>
            <div className="truncate text-[11px] text-muted-foreground">
              {business?.district} · TIN {business?.tin ?? "—"}
            </div>
          </div>
          <RoleBadge role={role} label={roleLabel} className="ml-auto" withIcon={false} />
        </div>

        <DropdownMenuLabel className="mt-1">{t("common.branch")}</DropdownMenuLabel>
        {branches.map((b) => {
          const locked = role === "cashier" && b.id !== "br_kikuubo";
          return (
            <DropdownMenuItem
              key={b.id}
              disabled={locked}
              onSelect={() => {
                if (!locked) void setBranch(b.id);
              }}
              className="items-start"
            >
              <span className="mt-0.5 flex size-4 items-center justify-center">
                {b.id === branch?.id && <Check className="size-4 text-brand" />}
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1.5">
                  <span className="truncate font-semibold">{b.name}</span>
                  <span className="rounded bg-muted px-1 py-px font-mono text-[9px] font-bold tracking-wide text-muted-foreground">
                    {b.code}
                  </span>
                </span>
                <span className="mt-0.5 flex items-center gap-1 text-[11px] text-muted-foreground">
                  <MapPin className="size-3" />
                  {b.address}
                </span>
                {locked && (
                  <span className="mt-0.5 block text-[10px] font-medium text-muted-foreground">
                    {t("branch.cashierLocked", { branch: branch?.name ?? "" })}
                  </span>
                )}
              </span>
            </DropdownMenuItem>
          );
        })}

        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <Link href="/settings">
            <Building2 />
            <span className="flex-1">{t("settings.branches")}</span>
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link href="/settings">
            <Settings2 />
            <span className="flex-1">{t("settings.title")}</span>
          </Link>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
