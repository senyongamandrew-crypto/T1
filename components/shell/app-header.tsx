"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Plus } from "lucide-react";
import { useSession } from "@/components/providers/session-provider";
import { useI18n } from "@/lib/i18n/provider";
import { NAV_ITEMS } from "./nav-items";
import { BranchSwitcher } from "./branch-switcher";
import { LanguageSwitcher } from "./language-switcher";
import { SyncIndicator } from "./sync-indicator";
import { UserMenu } from "./user-menu";
import { RoleBadge } from "./role-badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** Mobile / tablet masthead — fixed top, always visible while selling. */
export function MobileHeader() {
  return (
    <header className="sticky top-0 z-40 border-b bg-background lg:hidden">
      <div className="flex h-[60px] items-center gap-2 px-3">
        <div className="min-w-0 flex-1">
          <BranchSwitcher compact />
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <SyncIndicator compact />
          <LanguageSwitcher compact />
          <UserMenu />
        </div>
      </div>
    </header>
  );
}

/** Desktop top bar — slim, contextual. Navigation lives in the sidebar. */
export function DesktopHeader() {
  const pathname = usePathname();
  const { t } = useI18n();
  const { role, can } = useSession();

  const active = NAV_ITEMS.find((item) => pathname.startsWith(item.href));
  const title = active ? t(active.labelKey) : t("settings.title");
  const subtitle = active ? t(active.descKey) : t("common.business");

  return (
    <header className="sticky top-0 z-30 hidden h-16 items-center gap-4 border-b bg-background px-6 lg:flex">
      <div className="min-w-0">
        <h1 className="font-display text-lg font-bold leading-tight tracking-tight">{title}</h1>
        <p className="text-[11px] leading-tight text-muted-foreground">{subtitle}</p>
      </div>

      <div className="ml-auto flex items-center gap-2">
        <RoleBadge role={role} label={t(`role.${role}` as "role.owner")} />
        <SyncIndicator />
        <LanguageSwitcher />
        {can("sale.create") && (
          <Button asChild variant="brand" size="sm" className="ml-1">
            <Link href="/sell">
              <Plus />
              {t("sell.newSale")}
            </Link>
          </Button>
        )}
        <UserMenu />
      </div>
    </header>
  );
}

/** Shared page title block used by every tab. */
export function PageHeader({
  title,
  subtitle,
  action,
  className,
}: {
  title: string;
  subtitle?: string;
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex items-start justify-between gap-3", className)}>
      <div className="min-w-0">
        <h1 className="font-display text-[22px] font-bold leading-tight tracking-tight sm:text-2xl">
          {title}
        </h1>
        {subtitle && <p className="mt-0.5 text-[13px] leading-snug text-muted-foreground">{subtitle}</p>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}
