"use client";

import { useLiveQuery } from "dexie-react-hooks";
import { getDb } from "@/lib/db";
import { creditState } from "@/lib/analytics";

export type NavBadges = { lowStock: number; overdueCredit: number };

/** Badge counts for the Stock / Ledgers tabs. Cheap enough to run live. */
export function useNavBadges(
  businessId: string | undefined,
  branchId: string | undefined,
): NavBadges {
  const data = useLiveQuery(
    async () => {
      if (!businessId || !branchId) return { lowStock: 0, overdueCredit: 0 };
      const db = getDb();
      const [products, levels, ledger] = await Promise.all([
        db.products.where("business_id").equals(businessId).toArray(),
        db.stock_levels.where("branch_id").equals(branchId).toArray(),
        db.customers_credit_ledger.where("business_id").equals(businessId).toArray(),
      ]);

      const byProduct = new Map(levels.map((l) => [l.product_id, l]));
      const lowStock = products.filter((p) => {
        const level = byProduct.get(p.id);
        return p.track_stock && level ? level.quantity <= level.reorder_level : false;
      }).length;

      const states = creditState(ledger);
      let overdueCredit = 0;
      for (const st of states.values()) if (st.overdue > 0) overdueCredit += 1;
      return { lowStock, overdueCredit };
    },
    [businessId, branchId],
    { lowStock: 0, overdueCredit: 0 },
  );
  return data ?? { lowStock: 0, overdueCredit: 0 };
}
