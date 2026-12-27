"use client";

import * as React from "react";
import Link from "next/link";
import { useTheme } from "next-themes";
import {
  Boxes, ClipboardCheck, Contrast, Languages, Moon, RotateCcw, Settings,
  ShieldHalf, ShieldCheck, Sun, SunMedium, UserRound, Users,
} from "lucide-react";
import { toast } from "sonner";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel,
  DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator,
  DropdownMenuTrigger, DropdownMenuCheckboxItem,
} from "@/components/ui/dropdown-menu";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { useSession } from "@/components/providers/session-provider";
import { useOutdoor } from "@/components/providers/theme-provider";
import { useI18n } from "@/lib/i18n/provider";
import { ROLE_META, USER_ROLES, type UserRole } from "@/lib/domain";
import { initialsOf } from "@/lib/utils";
import { resetDemoData, SAMPLE_BUSINESS_ID } from "@/lib/db/seed";
import { RoleBadge } from "./role-badge";

const ROLE_ICON: Record<UserRole, typeof ShieldCheck> = {
  owner: ShieldCheck,
  manager: ShieldHalf,
  cashier: UserRound,
  stock_clerk: Boxes,
  auditor: ClipboardCheck,
};

export function UserMenu() {
  const { staff, role, setRole, ready, business } = useSession();
  // The showroom shop's rebuild is only offered while the showroom shop is the
  // one open. On a real shop it would be a button that deletes the books.
  const onSampleShop = business?.id === SAMPLE_BUSINESS_ID;
  const { t, language } = useI18n();
  const { theme, setTheme } = useTheme();
  const { outdoor, setOutdoor } = useOutdoor();
  const [resetting, setResetting] = React.useState(false);

  const name = staff?.full_name ?? "—";
  const roleLabel = t(`role.${role}` as "role.owner");

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="relative rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          aria-label={`${t("role.signedInAs")} ${name} (${roleLabel})`}
        >
          <Avatar className="size-10 border border-border bg-secondary">
            <AvatarFallback className="bg-secondary font-display text-[12px] font-bold">
              {ready ? initialsOf(name) : "··"}
            </AvatarFallback>
          </Avatar>
          <span className="absolute -bottom-0.5 -right-0.5 flex size-3.5 items-center justify-center rounded-full border-2 border-background bg-brand">
            <span className="size-1.5 rounded-full bg-brand-foreground" />
          </span>
        </button>
      </DropdownMenuTrigger>

      <DropdownMenuContent align="end" className="w-[18rem]">
        <div className="flex items-center gap-2.5 p-1.5">
          <Avatar className="size-10">
            <AvatarFallback className="bg-ink font-display text-sm font-bold text-background">
              {initialsOf(name)}
            </AvatarFallback>
          </Avatar>
          <div className="min-w-0 flex-1">
            <div className="truncate text-[13px] font-bold">{name}</div>
            <div className="truncate text-[11px] text-muted-foreground">{staff?.phone}</div>
          </div>
          <RoleBadge role={role} label={roleLabel} />
        </div>

        <DropdownMenuSeparator />

        <DropdownMenuLabel>{t("role.demoSwitch")}</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={role} onValueChange={(v) => void setRole(v as UserRole)}>
          {USER_ROLES.map((r) => {
            const Icon = ROLE_ICON[r];
            return (
              <DropdownMenuRadioItem key={r} value={r} className="items-start">
                <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                <span className="flex-1">
                  <span className="block font-semibold leading-tight">{t(`role.${r}` as "role.owner")}</span>
                  <span className="mt-0.5 block text-[11px] leading-snug text-muted-foreground">
                    {t(ROLE_META[r].descKey)}
                  </span>
                </span>
              </DropdownMenuRadioItem>
            );
          })}
        </DropdownMenuRadioGroup>

        <DropdownMenuSeparator />

        <DropdownMenuLabel>{t("theme.label")}</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={theme ?? "system"} onValueChange={setTheme}>
          <DropdownMenuRadioItem value="light">
            <Sun className="size-4" />
            <span className="ml-1">{t("theme.light")}</span>
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="dark">
            <Moon className="size-4" />
            <span className="ml-1">{t("theme.dark")}</span>
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="system">
            <SunMedium className="size-4" />
            <span className="ml-1">{t("theme.system")}</span>
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>

        <DropdownMenuCheckboxItem checked={outdoor} onCheckedChange={(v) => setOutdoor(Boolean(v))}>
          <Contrast className="size-4" />
          <span className="ml-1">
            {t("theme.outdoor")}
            <span className="mt-0.5 block text-[11px] leading-snug text-muted-foreground">
              {t("theme.outdoorHint")}
            </span>
          </span>
        </DropdownMenuCheckboxItem>

        <DropdownMenuSeparator />

        <DropdownMenuItem asChild>
          <Link href="/settings">
            <Users />
            <span className="flex-1">{t("settings.staff")}</span>
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          {/* The masthead's language button moved into the account sheet; on a
              desktop the same control lives in Settings, so this row points
              there and names the language it will change. */}
          <Link href="/settings">
            <Languages />
            <span className="flex-1">{t("acct.language")}</span>
            <span className="text-[10.5px] font-semibold text-muted-foreground">{language.native}</span>
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link href="/settings">
            <Settings />
            <span className="flex-1">{t("settings.title")}</span>
          </Link>
        </DropdownMenuItem>
        {onSampleShop ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onSelect={async (e) => {
                e.preventDefault();
                setResetting(true);
                await resetDemoData();
                setResetting(false);
                toast.success(t("demo.rebuilt"), {
                  description: t("demo.rebuildDesc"),
                });
              }}
              disabled={resetting}
            >
              <RotateCcw />
              <span className="flex-1">{t("demo.rebuild")}</span>
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
