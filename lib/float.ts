/**
 * Float arithmetic — the hand-over question, answered once.
 *
 *     expected = opening float + commissions − cash pushed out
 *     variance = counted − expected
 *
 * Written apart from IndexedDB because it is the one number a cashier and an
 * owner will argue about: it has to be computable in a test, in a receipt and on
 * screen from the same code. A positive variance means the drawer is over, a
 * negative one means it is short — both are stored, neither is "corrected".
 */

export type FloatMathInput = {
  opening_float: number;
  commissions: number;
  withdrawals: number;
  counted: number;
};

export type FloatMath = {
  /** What should be in the drawer or till at hand-over. */
  expected: number;
  /** counted − expected. Negative = short. */
  variance: number;
  /** True when the shift balances exactly. */
  balanced: boolean;
};

export function floatMath(input: FloatMathInput): FloatMath {
  const opening = Math.round(input.opening_float);
  const commissions = Math.round(input.commissions);
  const withdrawals = Math.round(input.withdrawals);
  const counted = Math.round(input.counted);
  const expected = opening + commissions - withdrawals;
  const variance = counted - expected;
  return { expected, variance, balanced: variance === 0 };
}

/** The one-line summary a hand-over note carries. */
export function describeFloat(maths: FloatMath): string {
  if (maths.balanced) return "Balanced";
  return maths.variance > 0
    ? `Over by ${maths.variance.toLocaleString("en-UG")}`
    : `Short by ${Math.abs(maths.variance).toLocaleString("en-UG")}`;
}
