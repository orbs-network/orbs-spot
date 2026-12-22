import BN from "bignumber.js";
import { DetailRow } from "@/components/ui/detail-row";
import { formatDisplayAmount } from "@/lib/token-display";
import { getUsdValue } from "@/lib/swap/quote-valuation";
import type { useSwapFees } from "./use-swap-fees";

function formatFeeUsd(amount: BN, price?: string) {
  if (amount.isZero()) return "$0.00";
  const value = getUsdValue(amount.toFixed(), price);
  if (!value) return;
  const usd = BN(value);
  return usd.lt("0.01") ? "<$0.01" : `~$${usd.toFormat(2, BN.ROUND_HALF_UP)}`;
}

export function formatSwapFee(total: BN, price: string | undefined, symbol: string) {
  return formatFeeUsd(total, price) ?? `${formatDisplayAmount(total.toFixed())} ${symbol}`;
}

export function SwapFeeRows({ fees, price }: { fees: ReturnType<typeof useSwapFees>; price?: string }) {
  return fees?.rows.map(({ label, tooltip, value, amount }) => {
    const usd = formatFeeUsd(BN(amount), price);
    return (
      <DetailRow key={label} label={label} tooltip={tooltip} valueClassName="tabular-nums">
        <span className="inline-flex flex-wrap justify-end gap-x-1">
          <span>{value}</span>
          {usd && <span className="text-muted-foreground">({usd})</span>}
        </span>
      </DetailRow>
    );
  });
}
