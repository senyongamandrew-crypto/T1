"use client";

/**
 * The shop's own word for the person at the counter.
 *
 * Everything that shows a counter operator — the team list, the shift gate, the
 * on-shift banner, the audit label — asks this hook, so changing the word in
 * Settings changes it everywhere at once and no screen keeps a stale "Cashier".
 */

import { useSession } from "@/components/providers/session-provider";
import {
  isOperator,
  operatorTitleChoices,
  resolveOperatorLabel,
  staffOperatorTitle,
  type ShopShape,
} from "@/lib/staff/titles";
import type { UserRoleRecord } from "@/types/domain";

export function useOperatorLabel() {
  const { business } = useSession();
  const featureConfig = business?.settings?.featureConfig as
    | { categoryId?: string }
    | undefined;

  const shape: ShopShape = {
    category: business?.category ?? null,
    tradeId: featureConfig?.categoryId ?? null,
  };

  const shopLabel = resolveOperatorLabel(business?.operator_label ?? null, shape);

  return {
    shape,
    /** The shop-wide word, e.g. "Bartender". */
    shopLabel,
    /** Suggested alternatives for the settings picker. */
    choices: operatorTitleChoices(shape),
    /**
     * This person's own title — their job title if they have one, otherwise the
     * shop's label for counter staff, otherwise an empty string for roles the
     * label does not describe (an owner is not a cashier).
     */
    labelFor: (person: Pick<UserRoleRecord, "role" | "job_title"> | null | undefined): string => {
      if (!person) return shopLabel;
      if (!isOperator(person.role)) return staffOperatorTitle(person, null, shape);
      return staffOperatorTitle(person, business?.operator_label ?? null, shape) || shopLabel;
    },
  };
}
