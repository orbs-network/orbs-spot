import BN from "bignumber.js";
import type { BestTradeQuote, Currency } from "@/lib/types";
import { toAmountUI } from "@/lib/utils";
import { useSwapFees } from "./use-swap-fees";

export function ReceiveBreakdown({ quote, output }: { quote: BestTradeQuote; output: Currency }) {
  const fees = useSwapFees(quote, output);
  if (!fees) return <>Estimated output after fees.</>;

  const formatAmount = (amount: BN) => `${amount.precision(7, BN.ROUND_DOWN).toFormat()} ${output.symbol}`;
  const net = BN(toAmountUI(quote.outAmount, output.decimals));
  const { gross, protocolFee, partnerFee } = fees;
  const rows: [string, BN][] = [
    ["Before costs", gross],
    ["Protocol fee", protocolFee.negated()],
  ];
  if (fees.showPartnerFee) rows.push(["Platform fee", partnerFee.negated()]);

  return (
    <span className="grid gap-1 tabular-nums">
      {rows.map(([label, amount]) => (
        <span key={label} className="flex items-baseline justify-between gap-3">
          <span className="shrink-0">{label}</span>
          <span className="text-right [overflow-wrap:anywhere]">{formatAmount(amount)}</span>
        </span>
      ))}
      <span className="mt-1 flex items-baseline justify-between gap-3 border-t border-border pt-2 font-semibold">
        <span>To</span>
        <span className="text-right [overflow-wrap:anywhere]">{formatAmount(net)}</span>
      </span>
    </span>
  );
}
