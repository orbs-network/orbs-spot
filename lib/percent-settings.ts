export const MAX_PERCENT_SETTING = 99.99;
export const MAX_SWAP_SLIPPAGE = 50;

export function validSwapSlippage(value: unknown): value is number {
  return validPercent(value) && value <= MAX_SWAP_SLIPPAGE;
}

export function validPercent(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= MAX_PERCENT_SETTING;
}

export function resolvePercent(value: unknown, fallback: number): number {
  return validPercent(value) ? value : fallback;
}
