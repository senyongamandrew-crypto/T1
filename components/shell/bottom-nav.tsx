"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useSession } from "@/components/providers/session-provider";
import { useI18n } from "@/lib/i18n/provider";
import { useNavBadges } from "@/lib/hooks/use-shop";
import { cn } from "@/lib/utils";
import { NAV_ITEMS } from "./nav-items";

/**
 * Primary navigation — only the modules this role can open.
 *
 * A cashier's bar is two tabs (Sell, Stock) plus their shift drawer on the
 * till; showing five greyed-out tabs would only advertise what they cannot do.
 */
export function BottomNav() {
  const pathname = usePathname();
  const { t } = useI18n();
  const { business, branch, can } = useSession();
  const badges = useNavBadges(business?.id, branch?.id);
  const items = NAV_ITEMS.filter((item) => can(item.permission));

  return (
    <nav
      aria-label={t("nav.primary")}
      className="fixed inset-x-0 bottom-0 z-40 border-t bg-background shadow-nav lg:hidden"
      style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
    >
      <ul
        className="mx-auto grid h-[62px] max-w-lg"
        style={{ gridTemplateColumns: `repeat(${Math.max(1, items.length)}, minmax(0, 1fr))` }}
      >
        {items.map((item) => {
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
            <li key={item.key} className="flex">
              <Link
                href={allowed ? item.href : "#"}
                aria-current={active ? "page" : undefined}
                aria-disabled={!allowed}
                onClick={(e) => {
                  if (!allowed) e.preventDefault();
                }}
                className={cn(
                  "group relative flex flex-1 flex-col items-center justify-center gap-1 pt-1.5 transition-colors",
                  active ? "text-foreground" : "text-muted-foreground",
                  !allowed && "opacity-40",
                )}
              >
                <span
                  className={cn(
                    "relative flex h-7 w-12 items-center justify-center rounded-lg transition-all duration-200",
                    active && "bg-brand/20",
                  )}
                >
                  <Icon
                    className={cn(
                      "size-[21px] transition-transform",
                      active ? "stroke-[2.4px] text-foreground" : "stroke-[1.8px]",
                    )}
                  />
                  {badge > 0 && (
                    <span className="absolute -right-0.5 -top-1 flex min-w-[15px] items-center justify-center rounded-full bg-destructive px-1 text-[9px] font-bold leading-[15px] text-destructive-foreground">
                      {badge > 9 ? "9+" : badge}
                    </span>
                  )}
                </span>
                <span
                  className={cn(
                    "max-w-full truncate px-0.5 text-[10px] leading-none tracking-tight",
                    active ? "font-bold" : "font-semibold",
                  )}
                >
                  {t(item.labelKey)}
                </span>
                {active && (
                  <span className="absolute inset-x-5 top-0 h-[3px] rounded-b-full bg-brand" />
                )}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
