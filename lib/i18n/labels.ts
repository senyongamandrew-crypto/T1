"use client";

/**
 * Domain words, translated once.
 *
 * Payment rails, expense categories, stock movements and roles are vocabulary,
 * not copy: they appear in eleven screens, on receipts, in SMS and in CSV
 * exports. This hook is the single place the app asks "what is this rail called
 * in the reader's language?".
 */

import * as React from "react";
import { useI18n } from "./provider";
import {
  EXPENSE_LABEL_KEY,
  MOVEMENT_LABEL_KEY,
  PAYMENT_LABEL_KEY,
  PAYMENT_RAIL_KEY,
  PAYMENT_SHORT_KEY,
  ROLE_LABEL_KEY,
  type ExpenseCategory,
  type PaymentMethod,
  type StockMovementType,
  type UserRole,
} from "@/lib/domain";

export type Labels = {
  payment: (method: PaymentMethod) => string;
  paymentShort: (method: PaymentMethod) => string;
  rail: (method: PaymentMethod) => string;
  expense: (category: ExpenseCategory) => string;
  movement: (type: StockMovementType) => string;
  role: (role: UserRole) => string;
};

export function useLabels(): Labels {
  const { t } = useI18n();
  return React.useMemo<Labels>(
    () => ({
      payment: (method) => t(PAYMENT_LABEL_KEY[method]),
      paymentShort: (method) => t(PAYMENT_SHORT_KEY[method]),
      rail: (method) => t(PAYMENT_RAIL_KEY[method]),
      expense: (category) => t(EXPENSE_LABEL_KEY[category]),
      movement: (type) => t(MOVEMENT_LABEL_KEY[type]),
      role: (role) => t(ROLE_LABEL_KEY[role]),
    }),
    [t],
  );
}
