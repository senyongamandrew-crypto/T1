"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { LayoutGrid } from "lucide-react";
import { useSession } from "@/components/providers/session-provider";
import { useI18n } from "@/lib/i18n/provider";
import { useNavBadges } from "@/lib/hooks/use-shop";
import { cn } from "@/lib/utils";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { isOverflowActive, mobileNav, MORE_CARD_DESC, visibleNav, type NavItem } from "./nav-items";
import { useModules } from "@/lib/hooks/use-modules";

/**
 * Primary navigation — only the modules this role can open, never more than five
 * of them.
 *
 * Eight tabs in one row is what put `CRM & Marketing` on screen as `CRM & Ma`:
 * a 10 px label in a 40 px cell does not wrap, it truncates, so the last tab on
 * the right lost its end. The bar now shows four screens and a `More` tab, and
 * everything past the fourth lives in a sheet that has room for a real label,
 * a line of description and a badge. A role with five screens or fewer still
 * gets a flat bar and no sheet — an empty `More` is worse than none.
 *
 * The cells are the same height and rhythm as before (62 px, icon over label),
 * so the till, the cart drawer and the shift bar all keep the space they had.
 */
export function BottomNav() {
  const pathname = usePathname();
  const { t } = useI18n();
  const { business, branch, can } = useSession();
  const badges = useNavBadges(business?.id, branch?.id);
  const { has } = useModules();
  const [moreOpen, setMoreOpen] = React.useState(false);
  const items = visibleNav(can, has);
  const { primary, overflow } = mobileNav(items);
  const moreActive = isOverflowActive(overflow, pathname);

  // A tap inside the sheet is a navigation: close it, or the new screen appears
  // behind an overlay and reads as "nothing happened".
  React.useEffect(() => {
    setMoreOpen(false);
  }, [pathname]);

  /** The badge number for an entry, in one place for the bar and the sheet. */
  const badgeOf = React.useCallback(
    (item: NavItem) =>
      item.badge === "lowStock" ? badges.lowStock : item.badge === "overdueCredit" ? badges.overdueCredit : 0,
    [badges.lowStock, badges.overdueCredit],
  );

  return (
    <>
      <nav
        aria-label={t("nav.primary")}
        className="fixed inset-x-0 bottom-0 z-40 border-t border-sidebar-border bg-nav shadow-nav lg:hidden"
        style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
      >
        <ul
          className="mx-auto grid h-[62px] max-w-lg"
          style={{ gridTemplateColumns: `repeat(${Math.max(1, primary.length + (overflow.length ? 1 : 0))}, minmax(0, 1fr))` }}
        >
          {primary.map((item) => {
            const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
            const allowed = can(item.permission);
            const Icon = item.icon;
            const badge = badgeOf(item);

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
                    active ? "text-nav-active" : "text-nav-foreground",
                    !allowed && "opacity-40",
                  )}
                >
                  <span className="relative flex h-7 w-12 items-center justify-center">
                    <Icon
                      className={cn(
                        "size-[21px]",
                        active ? "stroke-[2.2px] text-nav-active" : "stroke-[1.7px]",
                      )}
                    />
                    {badge > 0 && (
                      <span className="tabular absolute -right-0.5 -top-1 flex min-w-[15px] items-center justify-center rounded bg-destructive px-1 text-[9px] font-bold leading-[15px] text-destructive-foreground">
                        {badge > 9 ? "9+" : badge}
                      </span>
                    )}
                  </span>
                  <span
                    className={cn(
                      "max-w-full truncate px-1 text-[10px] leading-none tracking-tight",
                      active ? "font-bold" : "font-semibold",
                    )}
                  >
                    {t(item.labelKey)}
                  </span>
                  {active && <span className="absolute inset-x-4 top-0 h-[2px] bg-nav-active" />}
                </Link>
              </li>
            );
          })}

          {overflow.length > 0 && (
            <li className="flex">
              <button
                type="button"
                aria-haspopup="dialog"
                aria-expanded={moreOpen}
                aria-current={moreActive ? "page" : undefined}
                onClick={() => setMoreOpen(true)}
                className={cn(
                  "group relative flex flex-1 flex-col items-center justify-center gap-1 pt-1.5 transition-colors",
                  moreActive ? "text-nav-active" : "text-nav-foreground",
                )}
              >
                <span className="relative flex h-7 w-12 items-center justify-center">
                  <LayoutGrid
                    className={cn(
                      "size-[21px]",
                      moreActive ? "stroke-[2.2px] text-nav-active" : "stroke-[1.7px]",
                    )}
                  />
                  {/* A dot, not a count: the sheet is a shelf of screens, and a
                      number on it would read as work waiting. */}
                  <span
                    className={cn(
                      "absolute right-1.5 top-1 size-1.5 rounded-full",
                      moreActive ? "bg-nav-active" : "bg-nav-foreground/60",
                    )}
                  />
                </span>
                <span
                  className={cn(
                    "max-w-full truncate px-1 text-[10px] leading-none tracking-tight",
                    moreActive ? "font-bold" : "font-semibold",
                  )}
                >
                  {t("nav.more")}
                </span>
                {moreActive && <span className="absolute inset-x-4 top-0 h-[2px] bg-nav-active" />}
              </button>
            </li>
          )}
        </ul>
      </nav>

      <Dialog open={moreOpen} onOpenChange={setMoreOpen}>
        <DialogContent
          className={cn(
            "left-0 top-auto bottom-0 w-full max-w-none translate-x-0 translate-y-0",
            "rounded-b-none rounded-t-xl border-x-0 border-b-0 p-0",
            "max-h-[82vh]",
          )}
          style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
        >
          <div className="border-b px-4 pb-3 pt-4 pr-12">
            <DialogTitle className="text-[15px]">{t("nav.more")}</DialogTitle>
            <DialogDescription className="mt-0.5 text-[11.5px] leading-snug">
              {t("nav.moreDesc")}
            </DialogDescription>
          </div>

          {/* A 2×2 grid: four cards, each with an icon, a name and the line that
              says what is inside. Not a list of eight — the sheet is a shelf, and
              a shelf you can read at a glance beats a column you scroll. */}
          <div className="grid grid-cols-2 gap-2 p-3">
            {overflow.map((item) => {
              const Icon = item.icon;
              const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
              const badge = badgeOf(item);
              return (
                <Link
                  key={item.key}
                  href={item.href}
                  aria-current={active ? "page" : undefined}
                  onClick={() => setMoreOpen(false)}
                  className={cn(
                    "flex min-h-[96px] flex-col gap-1.5 rounded-lg border p-3 transition-colors active:bg-muted",
                    active ? "border-primary/40 bg-primary/8" : "bg-card hover:bg-muted/60",
                  )}
                >
                  <span className="flex items-center gap-1.5">
                    <span
                      className={cn(
                        "flex size-9 items-center justify-center rounded-lg border",
                        active
                          ? "border-primary/40 bg-primary/10 text-primary"
                          : "bg-background text-muted-foreground",
                      )}
                    >
                      <Icon className="size-[18px]" />
                    </span>
                    {badge > 0 && (
                      <span className="tabular ml-auto rounded bg-destructive px-1 text-[9px] font-bold leading-[15px] text-destructive-foreground">
                        {badge > 9 ? "9+" : badge}
                      </span>
                    )}
                  </span>
                  <span
                    className={cn(
                      "text-[12.5px] leading-tight",
                      active ? "font-bold text-foreground" : "font-semibold",
                    )}
                  >
                    {t(item.labelKey)}
                  </span>
                  <span className="line-clamp-2 text-[10px] leading-snug text-muted-foreground">
                    {t(MORE_CARD_DESC[item.key] ?? item.descKey)}
                  </span>
                </Link>
              );
            })}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
