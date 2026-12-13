"use client";

import { useBestTradeSwapStore } from "@/lib/hooks/store";
import { useDerivedSwap } from "@/lib/hooks/use-derived-swap";
import type { BestTradeQuote } from "@/lib/types";
import { toAmountUI } from "@/lib/utils";
import { createContext, useContext } from "react";

type ReviewQuote = ReturnType<typeof useDerivedSwap> & { quote: BestTradeQuote | undefined };

export type SwapReviewSnapshot = {
  state: ReturnType<typeof useBestTradeSwapStore.getState>;
  quote: ReviewQuote;
  isPreparing: boolean;
  walletBusy: boolean;
};

// The dialog remains mounted during its exit animation, after the live form resets.
export const SwapReviewSnapshotContext = createContext<SwapReviewSnapshot | null>(null);

export function useSwapReviewState() {
  const live = useBestTradeSwapStore();
  const snapshot = useContext(SwapReviewSnapshotContext);
  return snapshot?.state ?? live;
}

export function useReviewQuote(): ReviewQuote {
  const current = useDerivedSwap();
  const reviewed = useBestTradeSwapStore(state => state.reviewedQuote);
  const reapproval = useBestTradeSwapStore(state => state.quoteReapproval ? state.review : undefined);
  const snapshot = useContext(SwapReviewSnapshotContext);
  const quote = reviewed ?? current.trade;
  const inputCurrency = reapproval?.inputCurrency ?? current.inputCurrency;
  const outputCurrency = reapproval?.outputCurrency ?? current.outputCurrency;
  return snapshot?.quote ?? { ...current, quote, inputCurrency, outputCurrency,
    inputAmount: quote ? toAmountUI(quote.inAmount, inputCurrency?.decimals) : current.inputAmount,
    parsedInputAmount: quote?.inAmount ?? current.parsedInputAmount,
    outputAmount: quote ? toAmountUI(quote.outAmount, outputCurrency?.decimals) : current.outputAmount,
  };
}
