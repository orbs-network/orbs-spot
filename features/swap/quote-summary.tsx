"use client";

import { SlippageValue } from "./slippage-value";
import { SwapFeeRows, formatSwapFee } from "./swap-fee-rows";
import { ReceiptText } from "lucide-react";
import { TradeDetails } from "@/components/trade-details";
import { DetailRow } from "@/components/ui/detail-row";
import { getExchangeRates } from "@/lib/exchange-rates";
import { TokenExchangeRate } from "@/components/exchange-rate";
import type { BestTradeQuote, Currency } from "@/lib/types";
import { useUsd } from "@/lib/hooks/use-usd";
import { useSwapFees } from "./use-swap-fees";
import styles from "./quote-summary.module.css";

export function SwapQuoteSummary({ trade, inputCurrency, outputCurrency }: {
  trade: BestTradeQuote;
  inputCurrency: Currency;
  outputCurrency: Currency;
}) {
  const inputUsd = useUsd(inputCurrency);
  const outputUsd = useUsd(outputCurrency);
  const fees = useSwapFees(trade, outputCurrency);
  const rates = getExchangeRates({ inAmount: trade.inAmount, outAmount: trade.outAmount,
    inputDecimals: inputCurrency.decimals, outputDecimals: outputCurrency.decimals });
  if (!rates) return null;

  const cost = fees && formatSwapFee(fees.protocolFee.plus(fees.partnerFee), outputUsd.price, outputCurrency.symbol);

  return (
    <div className="mb-2 text-muted-foreground">
      <TradeDetails
        data-swap-quote-summary
        label={cost ? `Estimated swap fees ${cost}. Show fee breakdown` : "Swap fee breakdown"}
        rate={
          <TokenExchangeRate
            rates={rates}
            inputCurrency={inputCurrency}
            outputCurrency={outputCurrency}
            inputTokenUsdPrice={inputUsd.price}
            outputTokenUsdPrice={outputUsd.price}
          />
        }
        summary={cost && (
          <span className={styles.cost}>
            {cost}
            <ReceiptText aria-hidden="true" className="size-3.5 shrink-0" />
          </span>
        )}
      >
        <SwapFeeRows fees={fees} price={outputUsd.price} />
        <DetailRow
          label="Network cost"
          tooltip="The swap is gasless. You sign an order without paying gas. Wrapping tokens or approving access to them may still cost gas."
        >
          <span className="text-emerald-800 dark:text-emerald-300">
            Gasless
          </span>
        </DetailRow>
        <DetailRow
          label="Slippage"
          tooltip="Your swap will not execute if the price moves against you by more than this percentage."
          value={<SlippageValue quote={trade} />}
        />
      </TradeDetails>
    </div>
  );
}
