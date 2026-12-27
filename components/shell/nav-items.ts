import {
  BookOpen, ClipboardList, House, Megaphone, Package, ScrollText, ShoppingBag, TrendingUp, Users,
} from "lucide-react";
import type { TranslationKey } from "@/lib/i18n";
import type { Permission } from "@/lib/domain";
import type { ModuleId } from "@/lib/categories/modules";

export type NavKey =
  | "home"
  | "sell"
  | "operations"
  | "stock"
  | "ledgers"
  | "growth"
  | "team"
  | "audit"
  | "marketing";

export type NavItem = {
  key: NavKey;
  href: string;
  labelKey: TranslationKey;
  descKey: TranslationKey;
  icon: typeof House;
  permission: Permission;
  /** Highlighted as the primary action in the mobile tab bar. */
  primary?: boolean;
  /** Where the module's badge number comes from. */
  badge?: "lowStock" | "overdueCredit" | "sync";
  /**
   * Feature modules this entry needs. Absent = always shown (to whoever holds
   * the permission). Present = shown only when the shop runs one of them, so a
   * kiosk never sees a bench and a workshop never sees "Add product" twice.
   */
  modules?: ModuleId[];
};

/**
 * The modules, each behind the permission that makes it meaningful — and, for
 * the service shapes, behind the modules the business actually runs. A Cashier
 * holds sell + stock.view, so their bar is Sell and Stock only; credit.view is
 * the Manager's debtors book; tax.view is the Owner's growth tools. The list is
 * the single source of truth for both navs.
 */
export const NAV_ITEMS: NavItem[] = [
  { key: "home", href: "/home", labelKey: "nav.home", descKey: "nav.home.desc", icon: House, permission: "report.view" },
  { key: "sell", href: "/sell", labelKey: "nav.sell", descKey: "nav.sell.desc", icon: ShoppingBag, permission: "sale.create", primary: true },
  {
    key: "operations",
    href: "/operations",
    labelKey: "nav.operations",
    descKey: "nav.operations.desc",
    icon: ClipboardList,
    permission: "sale.create",
    // A chair, a bench or a float. Not primary: the till is still the till.
    modules: ["service_tickets", "float_shifts"],
  },
  { key: "stock", href: "/stock", labelKey: "nav.stock", descKey: "nav.stock.desc", icon: Package, permission: "stock.view", badge: "lowStock" },
  { key: "ledgers", href: "/ledgers", labelKey: "nav.ledgers", descKey: "nav.ledgers.desc", icon: BookOpen, permission: "credit.view", badge: "overdueCredit" },
  { key: "growth", href: "/growth", labelKey: "nav.growth", descKey: "nav.growth.desc", icon: TrendingUp, permission: "tax.view" },
  // The two shelves that only some people may open: who works here, and what
  // everybody has been doing. The permission filters them for everyone else.
  { key: "team", href: "/team", labelKey: "nav.team", descKey: "nav.team.desc", icon: Users, permission: "staff.manage" },
  { key: "audit", href: "/audit", labelKey: "nav.audit", descKey: "nav.audit.desc", icon: ScrollText, permission: "audit.view" },
  // The online add-on. Owner and manager only, and only on a plan that carries it —
  // the screen itself explains the plan gate rather than hiding silently.
  { key: "marketing", href: "/marketing", labelKey: "nav.marketing", descKey: "nav.marketing.desc", icon: Megaphone, permission: "marketing.manage" },
];

/**
 * The entries this person may see: permission first, then the shop's modules.
 *
 * Kept here rather than repeated in the sidebar, the tab bar and the header, so
 * "which screens exist for this shop" has one answer.
 */
export function visibleNav(
  can: (permission: Permission) => boolean,
  hasModule: (id: ModuleId) => boolean,
): NavItem[] {
  return NAV_ITEMS.filter(
    (item) => can(item.permission) && (!item.modules || item.modules.some(hasModule)),
  );
}

/**
 * The one-line descriptor each `More` card carries.
 *
 * Separate from `descKey` on purpose: the sidebar's line is a sentence about the
 * screen, the card's line is a sentence about what the owner can *do* there, and
 * the four cards are read side by side rather than one at a time. An entry with
 * no card line (a service shop's Operations) falls back to its description.
 */
export const MORE_CARD_DESC: Partial<Record<NavKey, TranslationKey>> = {
  growth: "nav.growth.card",
  marketing: "nav.marketing.card",
  team: "nav.team.card",
  audit: "nav.audit.card",
};

/**
 * How many taps fit in a phone's bottom bar.
 *
 * Eight entries in one row is how `CRM & Marketing` ended up rendered as
 * `CRM & Ma`: the labels were truncating, not wrapping, so the last tab on the
 * right lost its end. Five is the number that fits at 320 px with a 10 px label —
 * four screens plus the `More` sheet that holds the rest.
 */
export const MOBILE_TABS = 5;
/** With overflow, the fifth slot belongs to `More`, so four screens show. */
export const MOBILE_PRIMARY = MOBILE_TABS - 1;

export type MobileNav = {
  /** Tabs rendered straight in the bar, left to right. */
  primary: NavItem[];
  /** Everything else, in the sheet behind `More`. Empty = no More tab. */
  overflow: NavItem[];
};

/**
 * The four screens that are the bar, by key.
 *
 * Not "the first four in the list": a shop that runs chairs also has
 * `Operations` sitting between Sell and Stock, and a positional slice would push
 * Ledgers into the sheet to make room for it. The till, the shelf, the debtors
 * book and the dashboard are the four a shopkeeper reaches for without thinking,
 * so they are named.
 */
const CORE_TABS: NavKey[] = ["home", "sell", "stock", "ledgers"];

/**
 * Split the role's screens into what the bottom bar shows and what `More` holds.
 *
 * A cashier sees two screens, so they get two tabs and no `More` — a sheet with
 * nothing in it is worse than no sheet. An owner sees eight or nine, so Home,
 * Sell, Stock and Ledgers stay put and Growth, CRM, Team, Audit and any service
 * screen move one tap deeper. Within each half the order is `NAV_ITEMS` order, so
 * the bar does not reshuffle between builds or between roles.
 */
export function mobileNav(items: NavItem[]): MobileNav {
  if (items.length <= MOBILE_TABS) return { primary: items, overflow: [] };

  const primary = items.filter((item) => CORE_TABS.includes(item.key)).slice(0, MOBILE_PRIMARY);
  const rest = items.filter((item) => !primary.includes(item));
  // A role that cannot open one of the four (a cashier manager without the
  // debtors book) still gets four taps: fill from the front rather than leaving
  // a hole in a bar that has the room.
  while (primary.length < MOBILE_PRIMARY && rest.length > 0) primary.push(rest.shift() as NavItem);

  return { primary, overflow: items.filter((item) => !primary.includes(item)) };
}

/** True when the current path is one of the screens `More` stands for. */
export function isOverflowActive(overflow: NavItem[], pathname: string): boolean {
  return overflow.some((item) => pathname === item.href || pathname.startsWith(`${item.href}/`));
}
