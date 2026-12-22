"use client";
import { FormLabel } from "@/components/ui/form-label";
import { getUsdValue } from "@/lib/swap/quote-valuation";
import { ReceiveBreakdown } from "@/features/swap/receive-breakdown";
import { formatDisplayAmount } from "@/lib/token-display";
import { toAmountUI } from "@/lib/utils";
import { CurrencyCard } from "@/components/currency-card";
import { ToggleCurrencies } from "@/components/toggle-currencies";
import { useDerivedSwap } from "@/lib/hooks/use-derived-swap";
import { usePartnerRegistrationToast } from "@/lib/hooks/use-partner-registration-toast";
import { useActionHandlers } from "@/lib/hooks/use-action-handlers";
import { Field } from "@/lib/types";
import { useTranslations } from "@/lib/use-translations";
import { FormActionPanel } from "@/components/form-action-panel";
import { SpotSwapQuoteDeveloperTrigger } from "@developer-tools";
import { SubmitSwap } from "@/features/swap/review";
import { SwapQuoteSummary } from "@/features/swap/quote-summary";
import { SubmitNativeConversion } from "@/features/swap/native-conversion";

export function SwapBestTradeForm() {
  const t = useTranslations();
  const { inputCurrency, outputCurrency, inputAmount, outputAmount, amountSide, trade, quoteUsd, isLoadingTrade, noLiquidity, quoteError, refetchTrade, nativeConversion } =
    useDerivedSwap();
  usePartnerRegistrationToast(quoteError);
  const { setInputAmount, setOutputAmount, handleCurrencyChange } = useActionHandlers();
  const quote = !nativeConversion && !isLoadingTrade && !quoteError && !noLiquidity ? trade : undefined;
  const grossOutput = quote && outputCurrency && amountSide === "input"
    ? toAmountUI(quote.originalQuote.amountOut, outputCurrency.decimals)
    : undefined;

  return (
    <div data-swap-form className="flex flex-col gap-2.5">
      <div data-currency-pair className="flex flex-col gap-1.5">
        <CurrencyCard
          currency={inputCurrency}
          onCurrencyChange={(currency: string) =>
            handleCurrencyChange(currency, Field.INPUT)
          }
          onAmountChange={setInputAmount}
          amount={inputAmount}
          usdValue={quoteUsd.inputAmountUsd}
          usdLoading={false}
          isLoading={isLoadingTrade && amountSide === "output"}
          title={t("from")}
        />
        <ToggleCurrencies outputAmount={outputAmount} />
        <CurrencyCard
          currency={outputCurrency}
          onCurrencyChange={(currency: string) =>
            handleCurrencyChange(currency, Field.OUTPUT)
          }
          side="output"
          onAmountChange={setOutputAmount}
          amount={grossOutput ?? outputAmount}
          usdValue={grossOutput === undefined ? quoteUsd.outputAmountUsd : getUsdValue(grossOutput, quoteUsd.outputTokenUsdPrice)}
          footer={quote && outputCurrency && (
            <div
              data-currency-footer
              className="relative isolate -mb-1 w-full space-y-1 pt-2.5 before:absolute before:-inset-x-6 before:top-0 before:-bottom-6 before:-z-10 before:bg-primary/5"
            >
              <FormLabel
                tooltip={<ReceiveBreakdown quote={quote} output={outputCurrency} />}
                tooltipAriaLabel="Receive amount after fees"
                textClassName="text-sm font-medium text-foreground"
              >
                Receive (incl. fees)
              </FormLabel>
              <p className="text-xl font-semibold tabular-nums [overflow-wrap:anywhere]">
                {formatDisplayAmount(toAmountUI(quote.outAmount, outputCurrency.decimals))} {outputCurrency.symbol}
              </p>
            </div>
          )}
          title={t("to")}
          titleAction={!nativeConversion ? <SpotSwapQuoteDeveloperTrigger /> : undefined}
          isLoading={isLoadingTrade && amountSide === "input"}
          usdLoading={isLoadingTrade && amountSide === "input"}
          statusText={noLiquidity ? t("noLiquidity") : undefined}
        />
      </div>
      {quoteError && <div role="alert" className="flex items-center justify-between gap-3 border border-destructive/40 p-3 text-sm">
        <span>Could not load a quote. Try again.</span>
        <button type="button" className="shrink-0 text-primary underline focus-visible:outline-2 focus-visible:outline-primary" onClick={() => void refetchTrade()}>Retry quote</button>
      </div>}
      {trade && inputCurrency && outputCurrency && !isLoadingTrade && !quoteError && !noLiquidity && (
        <SwapQuoteSummary key={`${inputCurrency.address}:${outputCurrency.address}`} trade={trade} inputCurrency={inputCurrency} outputCurrency={outputCurrency} />
      )}
      <FormActionPanel>
        {nativeConversion ? <SubmitNativeConversion direction={nativeConversion} /> : <SubmitSwap />}
      </FormActionPanel>
    </div>
  );
}
