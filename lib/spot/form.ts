import { OrderType, TimeUnit, type CalculateOrderFormParams } from "@orbs-network/spot-ui";

export function getOrderDraftKey(chainId: number, orderType: OrderType, inputToken?: string, outputToken?: string) {
  return `${chainId}:${orderType}:${inputToken}:${outputToken}`;
}

export function usesMarketPrice(orderType: OrderType, limitPriceEnabled: boolean) {
  return orderType !== OrderType.LIMIT && !limitPriceEnabled;
}

/** Editable values only. Amounts, defaults, validation and schedules come from calculateOrder. */
export type OrderInput = Partial<
  Omit<CalculateOrderFormParams["userInput"], "inputAmountUi">
>;

export function parseOrderDuration(raw: string | null): OrderInput["orderDuration"] {
  const match = raw?.match(/^([1-9]\d*)([mhd])$/i);
  if (!match) return undefined;

  const value = Number(match[1]);
  const suffix = match[2].toLowerCase();
  const unit = suffix === "m" ? TimeUnit.Minutes : suffix === "h" ? TimeUnit.Hours : TimeUnit.Days;
  return Number.isSafeInteger(value * unit) ? { value, unit } : undefined;
}
