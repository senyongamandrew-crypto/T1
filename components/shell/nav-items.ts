import { BookOpen, House, Package, ShoppingBag, TrendingUp } from "lucide-react";
import type { TranslationKey } from "@/lib/i18n";
import type { Permission } from "@/lib/domain";

export type NavKey = "home" | "sell" | "stock" | "ledgers" | "growth";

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
};

/**
 * The five modules, each behind the permission that makes it meaningful.
 * A Cashier holds sell + stock.view, so their bar is Sell and Stock only;
 * credit.view is the Manager's debtors book; tax.view is the Owner's growth
 * tools. The list is the single source of truth for both navs.
 */
export const NAV_ITEMS: NavItem[] = [
  { key: "home", href: "/home", labelKey: "nav.home", descKey: "nav.home.desc", icon: House, permission: "report.view" },
  { key: "sell", href: "/sell", labelKey: "nav.sell", descKey: "nav.sell.desc", icon: ShoppingBag, permission: "sale.create", primary: true },
  { key: "stock", href: "/stock", labelKey: "nav.stock", descKey: "nav.stock.desc", icon: Package, permission: "stock.view", badge: "lowStock" },
  { key: "ledgers", href: "/ledgers", labelKey: "nav.ledgers", descKey: "nav.ledgers.desc", icon: BookOpen, permission: "credit.view", badge: "overdueCredit" },
  { key: "growth", href: "/growth", labelKey: "nav.growth", descKey: "nav.growth.desc", icon: TrendingUp, permission: "tax.view" },
];
