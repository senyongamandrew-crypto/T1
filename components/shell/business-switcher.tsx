"use client";

/**
 * Business + branch switcher.
 *
 * One login can run several shops (a kiosk in Kikuubo, a pharmacy in Nakawa)
 * and each shop has branches. Both context switches live in one menu because
 * they are one decision: "where am I working right now?" Changing either one
 * re-scopes every query in the app to that business_id / branch_id.
 */

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Building2, Check, ChevronDown, LayoutGrid, MapPin, Plus, Settings2, Store } from "lucide-react";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel,
  DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useSession } from "@/components/providers/session-provider";
import { useI18n } from "@/lib/i18n/provider";
import { readFeatureConfig } from "@/lib/db/features";
import { categoryName } from "@/lib/features/selection";
import { BusinessMark } from "./brand-mark";
import { RoleBadge } from "./role-badge";
import { cn } from "@/lib/utils";

export function BusinessSwitcher({ compact = false }: { compact?: boolean }) {
  const { business, businesses, branches, branch, role, setBranch, switchBusiness, ready, can } =
    useSession();
  const { t } = useI18n();
  const router = useRouter();

  const roleLabel = t(`role.${role}` as "role.owner");

  function addBusiness() {
    // Marks the wizard as deliberately opened, so it does not bounce back.
    try {
      window.sessionStorage.setItem("hax_onboarding", "1");
    } catch {
      /* private mode */
    }
    router.push("/onboarding");
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className={cn(
            "group flex min-w-0 items-center gap-2.5 rounded-lg py-1 pr-1 text-left transition-colors",
            "hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          )}
          aria-label={t("biz.switch")}
        >
          <BusinessMark size={compact ? 32 : 36} />
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1">
              <span className="truncate text-[13px] font-bold leading-tight tracking-tight sm:text-sm">
                {ready ? (
                  (business?.name ?? "—")
                ) : (
                  <span className="inline-block h-3.5 w-32 rounded bg-muted align-middle" />
                )}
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

      <DropdownMenuContent align="start" className="w-[20rem]">
        <DropdownMenuLabel className="flex items-center justify-between">
          <span>{t("biz.mine")}</span>
          <span className="tabular text-[10px] font-semibold text-muted-foreground">
            {businesses.length}
          </span>
        </DropdownMenuLabel>

        <div className="max-h-[38vh] overflow-y-auto">
          {businesses.map((b) => {
            const active = b.id === business?.id;
            return (
              <DropdownMenuItem
                key={b.id}
                onSelect={() => {
                  if (!active) void switchBusiness(b.id);
                }}
                className={cn("items-center gap-2.5", active && "bg-muted/60")}
              >
                <BusinessMark business={b} size={30} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[12.5px] font-bold leading-tight">{b.name}</span>
                  <span className="mt-0.5 block truncate text-[10px] text-muted-foreground">
                    {/* The trade the shop actually chose, not the coarse column. */}
                    {categoryName(readFeatureConfig(b).categoryId)}
                    {b.district ? ` · ${b.district}` : ""}
                  </span>
                </span>
                {active ? <Check className="size-4 shrink-0 text-brand" /> : null}
              </DropdownMenuItem>
            );
          })}
        </div>

        <DropdownMenuItem
          onSelect={() => router.push("/choose")}
          className="mt-0.5"
          disabled={businesses.length < 2}
        >
          <LayoutGrid />
          <span className="flex-1">{t("biz.viewAll")}</span>
        </DropdownMenuItem>

        <DropdownMenuItem onSelect={addBusiness}>
          <Plus />
          <span className="flex-1">{t("biz.add")}</span>
        </DropdownMenuItem>

        <DropdownMenuSeparator />

        <DropdownMenuLabel className="flex items-center justify-between">
          <span>{t("biz.branchesOf")}</span>
          <span className="tabular text-[10px] font-semibold text-muted-foreground">{branches.length}</span>
        </DropdownMenuLabel>

        {branches.map((b) => {
          const locked = role === "cashier" && !!branch && branch.id !== b.id;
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
                  {b.address ?? b.district ?? "—"}
                </span>
                {locked ? (
                  <span className="mt-0.5 block text-[10px] font-medium text-muted-foreground">
                    {t("branch.cashierLocked", { branch: branch?.name ?? "" })}
                  </span>
                ) : null}
              </span>
            </DropdownMenuItem>
          );
        })}

        <DropdownMenuSeparator />

        {can("settings.manage") ? (
          <DropdownMenuItem asChild>
            <Link href="/settings">
              <Settings2 />
              <span className="flex-1">{t("settings.title")}</span>
            </Link>
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem asChild>
          <Link href="/settings">
            <Building2 />
            <span className="flex-1">{t("settings.businessDetails")}</span>
          </Link>
        </DropdownMenuItem>

        <div className="flex items-center gap-2 px-2 pb-1 pt-2">
          <RoleBadge role={role} label={roleLabel} />
          <span className="truncate text-[10px] text-muted-foreground">
            {business?.phone ?? business?.district ?? ""}
          </span>
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
