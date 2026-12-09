"use client";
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


  return (
    <div className="flex flex-col gap-2.5">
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
          amount={outputAmount}
          usdValue={quoteUsd.outputAmountUsd}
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
      <FormActionPanel>
        {nativeConversion ? <SubmitNativeConversion direction={nativeConversion} /> : <SubmitSwap />}
      </FormActionPanel>
      {trade && inputCurrency && outputCurrency && !isLoadingTrade && !quoteError && !noLiquidity && (
        <SwapQuoteSummary key={`${inputCurrency.address}:${outputCurrency.address}`} trade={trade} inputCurrency={inputCurrency} outputCurrency={outputCurrency} />
      )}
    </div>
  );
}
