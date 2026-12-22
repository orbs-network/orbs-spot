import BN from "bignumber.js";
import { useSpotSwapClient } from "@/lib/hooks/use-spot-swap-client";
import type { BestTradeQuote, Currency } from "@/lib/types";
import { toAmountUI } from "@/lib/utils";

function formatDeduction(fee: BN) {
  if (fee.isZero()) return "0.00";
  if (fee.lt("0.0001")) return "<0.0001";
  return fee.lt("0.01") ? fee.negated().toPrecision(2) : fee.negated().toFormat(2, BN.ROUND_HALF_UP);
}

export function useSwapFees(quote?: BestTradeQuote, output?: Currency) {
  const { data: client } = useSpotSwapClient(Boolean(quote && output));
  if (!quote || !output || !client) return;

  const { amountOut, feeAmount, protocolFeeAmount, platformFeeAmount, protocolFeeBps, platformFeeBps } = quote.originalQuote;
  const protocolPercent = BN(protocolFeeBps ?? client.protocolFeeBps).shiftedBy(-2);
  const partnerPercent = BN(platformFeeBps ?? client.platformFeeBps).shiftedBy(-2);
  const gross = BN(toAmountUI(amountOut, output.decimals));
  const partnerFee = BN(toAmountUI(platformFeeAmount ?? "0", output.decimals));
  const protocolFee = protocolFeeAmount == null
    ? BN(toAmountUI(feeAmount, output.decimals)).minus(partnerFee)
    : BN(toAmountUI(protocolFeeAmount, output.decimals));
  const showPartnerFee = partnerFee.gt(0);
  const rows = [
    {
      amount: protocolFee.toFixed(),
      label: `Protocol fee (${protocolPercent}%)`,
      value: `${formatDeduction(protocolFee)} ${output.symbol}`,
      tooltip: `The fee for using Orbs Spot is ${protocolPercent}% of the estimated ${output.symbol} output before fees.`,
    },
  ];
  if (showPartnerFee) {
    rows.push({
      amount: partnerFee.toFixed(),
      label: `Platform fee (${partnerPercent}%)`,
      value: `${formatDeduction(partnerFee)} ${output.symbol}`,
      tooltip: `This fee helps maintain and improve the trading experience. You pay ${partnerPercent.times(100).toFixed()} BPS (${partnerPercent}%) only if your trade executes.`,
    });
  }
  return {
    gross, protocolFee, partnerFee, showPartnerFee, rows,
  };
}
