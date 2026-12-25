"use client";

/**
 * Live reads for the loyalty surfaces.
 *
 * Everything here reads the **ledger**, never a balance column — the number on
 * screen is the same sum the till will validate against, so a redemption cannot
 * be offered that the writer would then refuse.
 */
import { useLiveQuery } from "dexie-react-hooks";
import { getDb } from "@/lib/db";
import { balanceOf, historyNewestFirst } from "@/lib/loyalty/points";
import type { LoyaltyConfig, LoyaltyLedger } from "@/types/domain";

/** The branch's rules; `undefined` while loading, `null` when never configured. */
export function useLoyaltyConfig(branchId: string | undefined): LoyaltyConfig | null | undefined {
  return useLiveQuery(async () => {
    if (!branchId) return null;
    const row = await getDb().loyalty_config.where("branch_id").equals(branchId).first();
    return row && row.deleted_at === null ? row : null;
  }, [branchId]);
}

export type CustomerPoints = {
  balance: number;
  valueUgx: number;
  entries: LoyaltyLedger[];
};

/** One customer's points, newest first, with what they are worth at the counter. */
export function useCustomerPoints(
  customerId: string | null | undefined,
  redeemValueUgx = 50,
): CustomerPoints | null {
  return (
    useLiveQuery(async (): Promise<CustomerPoints | null> => {
      if (!customerId) return null;
      const rows = await getDb()
        .loyalty_ledger.where("customer_id")
        .equals(customerId)
        .toArray();
      const live = rows.filter((row) => row.deleted_at === null);
      const balance = balanceOf(live);
      return {
        balance,
        valueUgx: Math.max(0, balance) * Math.max(0, Math.round(redeemValueUgx)),
        entries: historyNewestFirst(live),
      };
    }, [customerId, redeemValueUgx]) ?? null
  );
}
