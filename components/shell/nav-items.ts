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

export const NAV_ITEMS: NavItem[] = [
  { key: "home", href: "/home", labelKey: "nav.home", descKey: "nav.home.desc", icon: House, permission: "report.view" },
  { key: "sell", href: "/sell", labelKey: "nav.sell", descKey: "nav.sell.desc", icon: ShoppingBag, permission: "sale.create", primary: true },
  { key: "stock", href: "/stock", labelKey: "nav.stock", descKey: "nav.stock.desc", icon: Package, permission: "stock.adjust", badge: "lowStock" },
  { key: "ledgers", href: "/ledgers", labelKey: "nav.ledgers", descKey: "nav.ledgers.desc", icon: BookOpen, permission: "expense.view", badge: "overdueCredit" },
  { key: "growth", href: "/growth", labelKey: "nav.growth", descKey: "nav.growth.desc", icon: TrendingUp, permission: "report.view" },
];
