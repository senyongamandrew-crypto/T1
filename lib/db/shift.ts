/**
 * Which cash-up does this row belong to?
 *
 * A purchase behind the counter leaves the same drawer a sale enters, so the
 * kitchen receipt and the till receipt have to meet in the same shift — that is
 * the whole point of a cash-up. The shift is looked up rather than passed in
 * from the screen: a second surface (a delivery typed in at the store door, an
 * expense saved from Ledgers) must not be able to write money into a drawer
 * nobody can reconcile.
 */
import { getDb } from "./index";

export async function openShiftId(businessId: string, branchId: string): Promise<string | null> {
  const rows = await getDb().shifts.where("branch_id").equals(branchId).toArray();
  const open = rows
    .filter((shift) => shift.business_id === businessId && shift.status === "open")
    .sort((a, b) => b.opened_at.localeCompare(a.opened_at))[0];
  return open?.id ?? null;
}
