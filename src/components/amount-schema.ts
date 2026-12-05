import * as z from "zod"
import { AmountError, paiseToRupees, toPaise } from "@/lib/money"

/**
 * A rupee amount field for the entry form and the account dialog. It accepts
 * what the input holds (text such as "1234.56", or the loaded number) and
 * yields rupees that convert to integer paise exactly; anything with more
 * than two decimals, an exponent or nothing at all is refused with a message
 * instead of being rounded or saved as 0. With `allowNegative` a negative
 * amount passes through, for keepStoredNegativeOnly to judge per account.
 */
export function rupeeAmount(t: (key: string) => string, negativeKey: string, options: { allowNegative?: boolean } = {}) {
  return z.union([z.number(), z.string()]).transform((value, ctx) => {
    try {
      return paiseToRupees(toPaise(value, { allowNegative: options.allowNegative }))
    } catch (e) {
      const reason = e instanceof AmountError ? e.reason : "format"
      const key =
        reason === "negative" ? negativeKey
        : reason === "empty" ? "dataEntry.amountRequired"
        : reason === "too_large" ? "dataEntry.amountTooLarge"
        : "dataEntry.amountFormat"
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: t(key) })
      return z.NEVER
    }
  })
}

/**
 * Refuses a negative balance unless this same account (by id) already stored
 * exactly that balance: an overdrawn account a refresh read can be saved
 * untouched, but a negative amount is never typed in.
 */
export function keepStoredNegativeOnly(t: (key: string) => string, storedById: ReadonlyMap<string, number>) {
  return (acc: { id: string; balance: number }, ctx: z.RefinementCtx) => {
    if (acc.balance < 0 && storedById.get(acc.id) !== acc.balance) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["balance"], message: t("dataEntry.balanceMin") })
    }
  }
}

/** Each account's loaded balance by id, for keepStoredNegativeOnly. */
export function balancesById(accounts: ReadonlyArray<{ id: string; balance: number }> | undefined): Map<string, number> {
  return new Map((accounts ?? []).map((a) => [a.id, a.balance]))
}
