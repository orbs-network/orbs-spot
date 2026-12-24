"use client";
import { approvalTokenSymbol } from "@/lib/spot/token-utils";
import { useSpotSwapClient } from "@/lib/hooks/use-spot-swap-client";
import { useTokenAllowance } from "@/lib/hooks/use-token-allowance";
import { SlippageValue } from "./slippage-value";
import { SwapFeeRows } from "./swap-fee-rows";
import { useSwapFees } from "./use-swap-fees";
import { useDeveloperMode } from "@/lib/hooks/use-developer-mode";
import { useSwapBestTrade } from "@/lib/hooks/use-swap-best-trade";
import { SubmitButtonBase, SubmitSwapButton } from "@/components/submit-swap-button";
import { useActionHandlers } from "@/lib/hooks/use-action-handlers";
import { useCallback, useEffect, useState } from "react";
import { useFormatNumber, useToAmountUI } from "@/lib/hooks/common";
import { useBestTradeSwapStore } from "@/lib/hooks/store";
import { Field, SwapStatus, SwapStep } from "@/lib/types";
import { useConnection } from "wagmi";
import { getQuoteValuation } from "@/lib/swap/quote-valuation";
import { useUsd } from "@/lib/hooks/use-usd";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn, getExplorerUrl, getWrappedNativeCurrency, isNativeAddress, toAmountUI } from "@/lib/utils";
import { useTranslations } from "@/lib/use-translations";
import { WalletStepPreview } from "@/components/ui/wallet-step-preview";
import { DetailRow } from "@/components/ui/detail-row";
import { OrbsTradeReviewSummary } from "@/components/orbs-trade-review-summary";
import { SpotSwapDeveloperTrigger } from "@developer-tools";
import { OrderStatus } from "@orbs-network/spot-ui";
import { SwapReviewSnapshotContext, useReviewQuote, useSwapReviewState, type SwapReviewSnapshot } from "./use-review-quote";
import { Button } from "@/components/ui/button";
import { tokenDisplayDecimals, formatDisplayAmount, formatReceiptAmount } from "@/lib/token-display";
import { getExchangeRates } from "@/lib/exchange-rates";
import { TokenExchangeRate } from "@/components/exchange-rate";
import { SubmissionSteps, SubmissionOutcome, SubmissionSuccess, type SubmissionStep } from "@/components/submission-status";
import { ExternalLinkIcon, TrendingDown } from "lucide-react";
import Link from "next/link";
import { getOrderHref } from "@/lib/spot/order-link";

const Price = () => {
  const { quote, inputCurrency, outputCurrency } =
    useReviewQuote();

  const rates = getExchangeRates({
    inAmount: quote?.inAmount, outAmount: quote?.outAmount,
    inputDecimals: inputCurrency?.decimals, outputDecimals: outputCurrency?.decimals,
  });
  const inputUsd = useUsd(inputCurrency);
  const outputUsd = useUsd(outputCurrency);
  const quoteUsd = getQuoteValuation(quote, inputCurrency?.decimals, outputCurrency?.decimals, inputUsd.price, outputUsd.price);

  return (
    <DetailRow
      label="Price"
      value={
        <TokenExchangeRate showInvertIcon rates={rates} inputCurrency={inputCurrency} outputCurrency={outputCurrency} inputTokenUsdPrice={quoteUsd.inputTokenUsdPrice} outputTokenUsdPrice={quoteUsd.outputTokenUsdPrice} />
      }
      labelClassName="font-medium text-foreground"
      valueClassName="ml-auto max-w-full font-normal text-foreground"
    />
  );
};

const MinimumAmountOut = () => {
  const { quote, inputCurrency, outputCurrency } = useReviewQuote();
  const amount = useToAmountUI(outputCurrency?.decimals, quote?.minAmountOut);
  const inputUsd = useUsd(inputCurrency);
  const outputUsd = useUsd(outputCurrency);
  const quoteUsd = getQuoteValuation(quote, inputCurrency?.decimals, outputCurrency?.decimals, inputUsd.price, outputUsd.price);
  const usd = useFormatNumber({ value: quoteUsd.minimumAmountOutUsd, decimalScale: 2, prefix: "$" });
  const formatted = useFormatNumber({ value: amount, decimalScale: tokenDisplayDecimals(outputCurrency?.symbol, outputCurrency?.decimals) });
  return (
    <DetailRow
      label="Minimum received"
      tooltip={quote
        ? `The least you’ll receive based on the quoted price and your ${formatDisplayAmount(quote.slippage)}% slippage tolerance. If the price moves beyond that limit, the swap won’t execute and you won’t pay swap fees.`
        : undefined}
      value={
        <span className="inline-flex flex-wrap justify-end gap-x-1">
          <span>
            {formatted ?? "0"} {outputCurrency?.symbol}
          </span>
          {usd && <span className="text-muted-foreground">({usd})</span>}
        </span>
      }
      labelClassName="font-medium text-foreground"
      valueClassName="font-normal text-foreground"
    />
  );
};

const SwapFees = () => {
  const { quote, outputCurrency } = useReviewQuote();
  const { price } = useUsd(outputCurrency);
  const fees = useSwapFees(quote, outputCurrency);
  return <SwapFeeRows fees={fees} price={price} />;
};

const Details = () => {
  const { quote } = useReviewQuote();
  return (
    <div data-review-details className="mt-3 flex w-full flex-col gap-2 rounded-[14px] border border-primary/25 bg-primary/10 p-3">
      <MinimumAmountOut />
      <Price />
      <DetailRow
        label="Slippage"
        value={quote ? <SlippageValue quote={quote} /> : "—"}
      />
      <SwapFees />
    </div>
  );
};

function SwapAmountSummary() {
  const t = useTranslations();
  const current = useReviewQuote();
  const { status, review: reviewed } = useSwapReviewState();
  // Keep the reviewed amounts and pair visible while wallet actions are pending.
  const { inputCurrency, outputCurrency, inputAmount, outputAmount } = status && reviewed ? reviewed : current;
  const quoteUsd = status && reviewed ? reviewed : getQuoteValuation(current.quote, inputCurrency?.decimals, outputCurrency?.decimals, current.quoteUsd.inputTokenUsdPrice, current.quoteUsd.outputTokenUsdPrice);
  const inputUsdFormatted = useFormatNumber({ value: quoteUsd.inputAmountUsd, decimalScale: 2, prefix: "$" });
  const outputUsdFormatted = useFormatNumber({ value: quoteUsd.outputAmountUsd, decimalScale: 2, prefix: "$" });
  const inputAmountFormatted = useFormatNumber({ value: inputAmount, decimalScale: tokenDisplayDecimals(inputCurrency?.symbol, inputCurrency?.decimals) });
  const outputAmountFormatted = useFormatNumber({ value: outputAmount, decimalScale: tokenDisplayDecimals(outputCurrency?.symbol, outputCurrency?.decimals) });
  return <OrbsTradeReviewSummary
    pay={{ currency: inputCurrency, amount: inputAmountFormatted, usd: inputUsdFormatted }}
    receive={{ currency: outputCurrency, amount: outputAmountFormatted, usd: outputUsdFormatted ? `≈ ${outputUsdFormatted}` : undefined, label: t("to") }}
  />;
}

function SwapSuccess({ onClose }: { onClose: () => void }) {
  const { review, txHash, order, apiUrl } = useSwapReviewState();
  const explorerUrl = getExplorerUrl(review?.chainId, txHash);

  // Use the submitted trade snapshot so later quote refreshes cannot change the pair.
  return <div data-swap-execution="success"><SubmissionSuccess
    summary={review ? {
      input: <span title={review.inputAmount}>{formatReceiptAmount(review.inputAmount)} {review.inputCurrency.symbol}</span>,
      output: <span title={review.outputAmount}>{formatReceiptAmount(review.outputAmount)} {review.outputCurrency.symbol}</span>,
    } : undefined}
    message="Your swap has been completed successfully."
    onClose={onClose}
  >
    {explorerUrl && <a href={explorerUrl} target="_blank" rel="noopener noreferrer">
      View on explorer<ExternalLinkIcon aria-hidden="true" className="size-3" />
    </a>}
    {!explorerUrl && order && <Link href={getOrderHref(order, apiUrl)}>View order details</Link>}
  </SubmissionSuccess></div>;
}

function SwapStepPreview() {
  const { inputCurrency, quote } = useReviewQuote();
  const { confirmedWrappedInputAddress, confirmedApproval } = useSwapReviewState();
  const { data: client } = useSpotSwapClient();
  const { chainId } = useConnection();
  const native = isNativeAddress(inputCurrency?.address);
  const token = native ? getWrappedNativeCurrency(chainId) : inputCurrency;
  const { data: allowance } = useTokenAllowance({
    tokenAddress: token?.address,
    spenderAddress: client?.spenderAddress,
  });
  if (!inputCurrency || !quote || !client || chainId !== client.chainId || allowance === undefined) return null;
  return <WalletStepPreview
    wrap={native && !confirmedWrappedInputAddress && token
      ? { native: inputCurrency.symbol, wrapped: token.symbol } : undefined}
    needsApproval={!confirmedApproval && BigInt(allowance) < BigInt(quote.inAmount)}
    action="Swap"
  />;
}

function SwapSubmissionStatus({ onClose, onSwap, walletBusy }: { onClose: () => void; onSwap: () => void; walletBusy: boolean }) {
  const { status, steps = [], currentStep, currentStepIndex = 0, isAwaitingWallet,
    wrapTxHash, confirmedWrappedInputAddress, approvalTxHash, txHash, orderId, order, error, review, resetStore } = useSwapReviewState();
  const { address, chainId } = useConnection();
  const current = useReviewQuote();
  const { handleCurrencyChange } = useActionHandlers();
  const backToReview = () => {
    if (!orderId && confirmedWrappedInputAddress && review && review.chainId === chainId && review.account.toLowerCase() === address?.toLowerCase()
      && current.inputCurrency?.address.toLowerCase() === review.inputCurrency.address.toLowerCase()) {
      handleCurrencyChange(confirmedWrappedInputAddress, Field.INPUT);
    }
    resetStore();
  };
  const failed = status === SwapStatus.FAILED;
  const symbol = review?.inputCurrency.symbol ?? "token";
  const approvalSymbol = approvalTokenSymbol(review?.inputCurrency.address, symbol, getWrappedNativeCurrency(review?.chainId)?.symbol);
  const titles = {
    [SwapStep.WRAP]: `Wrap ${symbol}`,
    [SwapStep.APPROVE]: `Approve ${approvalSymbol}`,
    [SwapStep.SWAP]: "Swap",
  };
  const hashes = { [SwapStep.WRAP]: wrapTxHash, [SwapStep.APPROVE]: approvalTxHash, [SwapStep.SWAP]: txHash };
  const walletSteps = steps.map((id): SubmissionStep => ({
    id,
    title: titles[id],
    action: id === SwapStep.WRAP ? "wrap" : id === SwapStep.APPROVE ? "approve" : "sign",
    ...(order?.status === OrderStatus.Expired ? {} : {
      transactionHash: hashes[id],
      transactionUrl: getExplorerUrl(review?.chainId, hashes[id]),
    }),
  }));
  const instruction = !currentStep ? "Preparing wallet request…" : isAwaitingWallet
    ? currentStep === SwapStep.WRAP ? "Confirm wrapping in your wallet."
      : currentStep === SwapStep.APPROVE ? "Confirm approval in your wallet." : "Confirm the signature in your wallet."
    : currentStep === SwapStep.SWAP ? "Swap in progress" : "Waiting for confirmation.";

  const retryStep = failed && error?.retryStep;
  const retryLabels = { WRAP: "Retry wrap", APPROVE: "Retry approval", SWAP: "Retry swap" };
  if (status === SwapStatus.SUCCESS) return <SwapSuccess onClose={onClose} />;

  return <div data-swap-execution={failed ? "failed" : "loading"} className={cn("flex w-full flex-col gap-3", !failed && "mt-3")}>
    <section role={failed ? "alert" : "status"} aria-live={failed ? "assertive" : "polite"} aria-atomic="true" className={cn("flex flex-col gap-2", !failed && "pt-1")}>
      {failed && <SubmissionOutcome outcome="error" title="Swap not completed" message={error?.message} />}
      <SubmissionSteps steps={walletSteps} failed={failed} showStatus
        activeStep={retryStep ? steps.indexOf(retryStep) : currentStepIndex} instruction={instruction} />
    </section>
    {retryStep && <Button disabled={walletBusy} className="h-12 w-full rounded-[14px] text-base" onClick={onSwap}>
      {retryLabels[retryStep]}
    </Button>}
    {failed && <Button variant={retryStep ? "ghost" : "default"} className="h-12 w-full rounded-[14px] text-base" onClick={backToReview}>
      {error?.submissionUncertain ? "I checked history. Back to review" : "Back to review"}
    </Button>}
  </div>;
}

function SwapReviewContent({ status, walletBusy, onSwap, onClose }: { status?: SwapStatus; walletBusy: boolean; onSwap: () => void; onClose: () => void }) {
  const { currentStep, currentStepIndex } = useSwapReviewState();
  const preparing = status === SwapStatus.LOADING && !currentStep && !currentStepIndex;
  return <DialogContent className="flex max-w-[472px] flex-col overflow-hidden border-0 outline-none" data-trade-review data-orbs-swap-review presentation="center">
    <DialogHeader><DialogTitle>{status === SwapStatus.SUCCESS ? "Swap completed" : status === SwapStatus.LOADING && !preparing ? "Swapping" : status === SwapStatus.FAILED ? "Swap interrupted" : "Review swap"}</DialogTitle></DialogHeader>
    <div data-review-scroll className="min-h-0 overflow-y-auto overscroll-contain">
      {!status || preparing ? <Main preparing={preparing} walletBusy={walletBusy} onSwap={onSwap} /> : <>
        {status === SwapStatus.LOADING && <div className="border-b border-border pb-3"><SwapAmountSummary /></div>}
        <SwapSubmissionStatus onClose={onClose} onSwap={onSwap} walletBusy={walletBusy} />
      </>}
    </div>
  </DialogContent>;
}

export const SubmitSwap = () => {
  const { isDeveloperPlayground } = useDeveloperMode();
  const t = useTranslations();
  const open = useBestTradeSwapStore(state => state.isReviewOpen);
  const setOpen = useBestTradeSwapStore(state => state.setReviewOpen);
  useEffect(() => {
    if (isDeveloperPlayground) setOpen(false);
    return () => setOpen(false);
  }, [isDeveloperPlayground, setOpen]);
  const current = useReviewQuote();
  const { setInputAmount, } = useActionHandlers();
  const { status, isWalletBusy, reset, onSwapBestTrade } = useSwapBestTrade();
  const { isLoadingTrade } = current;
  const [closingSnapshot, setClosingSnapshot] = useState<SwapReviewSnapshot | null>(null);
  const snapshot = open ? null : closingSnapshot;
  const reviewStatus = snapshot ? snapshot.state.status : status;

  const closeReview = useCallback(() => {
    const state = useBestTradeSwapStore.getState();
    if (!state.isReviewOpen) return;
    // Freeze only the outgoing presentation; detach and reset the live draft immediately.
    setClosingSnapshot({
      state,
      quote: current,
      walletBusy: isWalletBusy && state.status !== SwapStatus.LOADING,
    });
    setOpen(false);
    if (state.status === SwapStatus.LOADING || state.status === SwapStatus.SUCCESS) {
      reset();
      setInputAmount('');
    }
  }, [current, isWalletBusy, reset, setInputAmount, setOpen]);

  const onOpenChange = useCallback(
    (nextOpen: boolean) => {
      if (nextOpen) {
        setClosingSnapshot(null);
        setOpen(true);
        return;
      }
      closeReview();
    },
    [closeReview, setOpen]
  );

  const onOpen = useCallback(() => {
    setClosingSnapshot(null);
    setOpen(true);
   if(status !== SwapStatus.LOADING) {
    reset();
    useBestTradeSwapStore.getState().updateStore({ reviewedQuote: current.trade });
   }
  }, [reset, setOpen, status, current.trade]);

  if (isDeveloperPlayground) {
    return <div className="flex w-full items-center gap-2">
      <SpotSwapDeveloperTrigger mode="live" />
      <SpotSwapDeveloperTrigger mode="demo" />
    </div>;
  }

  return (
    <div className="flex w-full items-center gap-2">
      <div className="min-w-0 flex-1">
        <Dialog open={open} onOpenChange={onOpenChange}>
          <SubmitSwapButton
            onClick={onOpen}
            isLoading={isLoadingTrade}
            text={isLoadingTrade ? t("fetchingQuote") : "Review"}
          />
          <SwapReviewSnapshotContext.Provider value={snapshot}>
            <SwapReviewContent
              status={reviewStatus}
              walletBusy={snapshot?.walletBusy ?? (isWalletBusy && status !== SwapStatus.LOADING)}
              onSwap={() => onSwapBestTrade(closeReview)}
              onClose={closeReview}
            />
          </SwapReviewSnapshotContext.Provider>
        </Dialog>
      </div>
    </div>
  );
};

const Main = ({ preparing, walletBusy, onSwap }: { preparing: boolean; walletBusy: boolean; onSwap: () => void }) => {
  const { quoteReapproval, review, confirmedWrappedInputAddress } = useSwapReviewState();
  const wrapped = confirmedWrappedInputAddress && getWrappedNativeCurrency(review?.chainId);
  const output = review?.outputCurrency;
  return (
    <>
        <SwapAmountSummary />
        <div className="mt-3 flex w-full flex-col gap-3">
          <Details />
          {quoteReapproval && output && (
            <div role="alert" className="rounded-[14px] border border-border bg-secondary/40 px-4 py-3">
              <p className="flex items-center gap-2 text-sm font-medium">
                <TrendingDown aria-hidden="true" className="size-4 shrink-0" />
                Minimum received decreased
              </p>
              <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1 text-sm">
                <dt className="text-muted-foreground">Previous</dt>
                <dd className="text-right tabular-nums text-muted-foreground [overflow-wrap:anywhere]">
                  {toAmountUI(quoteReapproval.previousMinimum, output.decimals)} {output.symbol}
                </dd>
                <dt className="font-medium">New minimum</dt>
                <dd className="text-right font-semibold tabular-nums [overflow-wrap:anywhere]">
                  {toAmountUI(quoteReapproval.currentMinimum, output.decimals)} {output.symbol}
                </dd>
              </dl>
            </div>
          )}
          {wrapped && (
            <p className="text-center text-xs text-muted-foreground">
              {review?.inputCurrency.symbol} already wrapped. This swap will use your {wrapped.symbol}.
            </p>
          )}
          <SwapStepPreview />
          {walletBusy && <p role="status" className="text-sm text-muted-foreground">Confirm the pending wallet request to submit this swap.</p>}
          {preparing ? (
            <Button data-submit-button className="h-12 w-full rounded-[14px] text-base" isLoading aria-busy>
              Swap
            </Button>
          ) : quoteReapproval || confirmedWrappedInputAddress ? <SubmitButtonBase
            chainId={review?.chainId}
            disabled={walletBusy}
            onClick={onSwap}
            isLoading={false}
            text={quoteReapproval ? "Confirm updated quote" : "Swap"}
          /> : <SubmitSwapButton
            disabled={walletBusy}
            onClick={onSwap}
            isLoading={false}
            text="Swap"
          />}
        </div>
    </>
  );
};
