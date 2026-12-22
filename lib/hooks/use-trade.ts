import { QuoteError } from "@orbs-network/spot-ui";
import { useQuery } from "@tanstack/react-query";
import type { Currency } from "../types";
import { useSettings } from "./use-settings";
import BN from "bignumber.js";
import { getWrappedNativeCurrency } from "../utils";
import { useDataChainId } from "./use-data-chain-id";
import { QUOTE_PREVIEW_ACCOUNT } from "@/lib/swap/quote-preview";
import { matchesSpotSwapQuoteAmount, spotSwapQuoteQueryOptions, type SwapAmountSide } from "@/lib/swap/quotes";
import { useConnection } from "wagmi";
import { useSwapStore } from "./store";
import { useCallback, useMemo } from "react";
import { useSpotSwapClient } from "./use-spot-swap-client";
import { getNativeConversion } from "../native-conversion";

export const useTrade = (
  inputCurrency?: Currency,
  outputCurrency?: Currency,
  parsedAmount = "",
  amountSide: SwapAmountSide = "input",
) => {
  const chainId = useDataChainId();
  const { address } = useConnection();
  const { slippage } = useSettings();
  const pauseQuote = useSwapStore(state => state.pauseQuote);
  const wrappedNative = getWrappedNativeCurrency(chainId)?.address;
  // Native/wrapped pairs show the direct conversion form on every tab.
  const usesSpotQuote = !getNativeConversion(
    inputCurrency?.address, outputCurrency?.address, wrappedNative,
  );
  const hasQuoteAmount = usesSpotQuote && Boolean(inputCurrency && outputCurrency) && BN(parsedAmount).gt(0);
  const quoteEnabled = hasQuoteAmount && !pauseQuote;
  const client = useSpotSwapClient(quoteEnabled);
  const quoteOptions = spotSwapQuoteQueryOptions(client.data, address ?? QUOTE_PREVIEW_ACCOUNT,
    inputCurrency, outputCurrency, parsedAmount, slippage, wrappedNative, amountSide);
  const query = useQuery({
    ...quoteOptions,
    enabled: quoteEnabled && Boolean(client.data),
    refetchInterval: state => pauseQuote || (state.state.error instanceof QuoteError && !state.state.error.retryable) ? false : 10_000,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: !pauseQuote,
    refetchOnReconnect: !pauseQuote,
  });
  const refetchQuote = query.refetch;
  const refetchClient = client.refetch;
  const configuredClient = client.data;
  // TanStack's enabled flag does not prevent imperative refetches.
  const refetch = useCallback(() => {
    if (!quoteEnabled || useSwapStore.getState().pauseQuote) return Promise.resolve(undefined);
    if (!configuredClient) return refetchClient().then(() => undefined);
    return refetchQuote();
  }, [configuredClient, quoteEnabled, refetchClient, refetchQuote]);

  const trade = usesSpotQuote && !query.error
    && matchesSpotSwapQuoteAmount(query.data, parsedAmount, amountSide)
    ? query.data : undefined;

  return useMemo(() => ({
    error: quoteEnabled ? client.error ?? query.error : null,
    isLoading: quoteEnabled && !trade && (client.isLoading || query.isLoading),
    refetch,
    data: trade,
    usesSpotQuote,
  }), [usesSpotQuote, quoteEnabled, client.error, client.isLoading, trade, query.error, query.isLoading, refetch]);
};
