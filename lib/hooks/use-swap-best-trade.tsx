import { assertSubmissionCanStart, createRecoverableSubmit } from "@/lib/spot/submission-recovery";
import { OrderSettlementError } from "../swap/settlement";
import { OrderStatus, type Order, type Partners } from "@orbs-network/spot-ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { erc20Abi, maxUint256, zeroAddress } from "viem";
import { refreshBalancesAfterFill, refreshTokenBalances } from "@/lib/balance-client";
import { useSignTypedDataPayload } from "./use-sign-typed-data";
import { TransactionRevertedError } from "./use-get-transaction-receipt";
import { useApproveToken } from "./use-token-approval";
import { useGetTokenAllowance } from "./use-token-allowance";
import { useWrapNativeToken } from "./use-wrap";
import { getWrappedNativeCurrency, isNativeAddress, toAmountUI } from "../utils";
import { useDerivedSwap } from "./use-derived-swap";
import { createSwapExecutor, SwapQuoteReapprovalRequiredError, SwapSubmissionUncertainError } from "@/lib/swap/execution";
import { createSwapToasts } from "@/lib/swap/use-swap-toasts";
import { useBestTradeSwapStore, useSwapStore } from "./store";
import { SwapStatus, SwapStep, type BestTradeQuote, type Currency } from "../types";
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useConnection, usePublicClient, useWalletClient } from "wagmi";
import { isUserRejectedError } from "../tx-rejection";
import { getFillTransactionHash, resolveSwapSettlementOrder, useSwapActivity } from "@/lib/swap/activity";
import { SPOT_SWAP_QUOTE_KEY, MIN_SWAP_VALUE_USD } from "@/lib/swap/quotes";
import { spotClientQueryOptions, invalidateOrderQueries } from "@/lib/spot/queries";
import { useSpotPartner } from "./use-spot-partner";
import { useDeveloperMode } from "./use-developer-mode";
import { assertMinimumQuoteValue, getQuoteValuation } from "../swap/quote-valuation";
import { trackFunnel } from "@/lib/funnel-analytics";
import { swapSubmissions } from "@/lib/swap/submissions";
import { acquireSubmissionLock, isSubmissionBusy, subscribeSubmissionLock } from "@/lib/spot/submission-lock";
import { toast } from "sonner";
import { createSubmissionToast } from "@/lib/spot/submission-toast";
import { useSpotApiUrl } from "./use-spot-api-url";
import { DEFAULT_SPOT_API_URL, getSpotApiUrl } from "@/lib/spot/api";
import { spotTokenUsdQueryOptions } from "@/lib/spot/prices";

const executor = createSwapExecutor();

type SwapAttempt = {
  id: string;
  account: `0x${string}`;
  chainId: number;
  partner: Partners;
  apiUrl: string;
  quote: BestTradeQuote;
  inputCurrency: Currency;
  outputCurrency: Currency;
  inputAmount: string;
  amount: string;
  signal: AbortSignal;
  releaseWalletLock: () => void;
  confirmedUpdate: boolean;
  reuseConfirmedWrap?: boolean;
  reuseConfirmedApproval?: boolean;
  toasts: ReturnType<typeof createSwapToasts>;
  progress: Partial<ReturnType<typeof useBestTradeSwapStore.getState>>;
  onSigned: () => void;
  submitting?: boolean;
};

function publishAttempt(attempt: SwapAttempt, progress: SwapAttempt["progress"]) {
  Object.assign(attempt.progress, progress);
  if (swapSubmissions.isCurrent(attempt.id)) useBestTradeSwapStore.getState().updateStore(progress);
}

function completeSwap(attempt: SwapAttempt, order: Order) {
  useSwapActivity.getState().settle(attempt.chainId, order.id, "confirmed", order, attempt.apiUrl);
  const txHash = getFillTransactionHash(order);
  const review = attempt.progress.review;
  trackFunnel({ name: "order_filled", module: "SWAP" });
  publishAttempt(attempt, { status: SwapStatus.SUCCESS, order, txHash,
    review: review ? { ...review, outputAmount: toAmountUI(order.dstAmountFilled, attempt.outputCurrency.decimals) } : review });
  attempt.toasts.onSwapSuccess(txHash, order);
}

export const useSwapBestTrade = () => {
  const reviewToast = useRef<ReturnType<typeof createSubmissionToast> | undefined>(undefined);
  const status = useBestTradeSwapStore(state => state.status);
  const updateStore = useBestTradeSwapStore(state => state.updateStore);
  const resetStore = useBestTradeSwapStore(state => state.resetStore);
  const totalSteps = useBestTradeSwapStore(state => state.totalSteps);
  const currentStepIndex = useBestTradeSwapStore(state => state.currentStepIndex);
  const txHash = useBestTradeSwapStore(state => state.txHash);
  const { inputCurrency, outputCurrency, trade, quoteUsd } = useDerivedSwap();
  const { partner } = useSpotPartner();
  const apiUrl = useSpotApiUrl();
  const { isDeveloperPlayground } = useDeveloperMode();
  const { address: account, chainId } = useConnection();
  const { data: walletClient } = useWalletClient();
  const publicClient = usePublicClient();
  const queryClient = useQueryClient();
  const getAllowance = useGetTokenAllowance();
  const { mutateAsync: approveToken } = useApproveToken();
  const { mutateAsync: wrapNative } = useWrapNativeToken();
  const { mutateAsync: signTypedData } = useSignTypedDataPayload();
  const isWalletBusy = useSyncExternalStore(subscribeSubmissionLock, isSubmissionBusy, () => false);

  useEffect(() => () => {
    const id = swapSubmissions.current();
    if (id) {
      swapSubmissions.detach(id);
      useSwapStore.getState().resumeQuotesFor(id);
    }
    resetStore();
  }, [resetStore]);

  const { mutate: swapBestTrade } = useMutation({
    retry: false,
    mutationFn: async (attempt: SwapAttempt) => {
      const toasts = attempt.toasts;
      const updateStore = (progress: SwapAttempt["progress"]) => publishAttempt(attempt, progress);
      const { account, chainId, partner, apiUrl, quote, inputCurrency, outputCurrency, inputAmount, amount, signal } = attempt;
      signal.throwIfAborted();
      await queryClient.cancelQueries({ queryKey: SPOT_SWAP_QUOTE_KEY });
      signal.throwIfAborted();
      if (!walletClient || !publicClient || publicClient.chain.id !== chainId) throw new Error("Connect your wallet to the selected network and review the swap again.");
      const client = await queryClient.fetchQuery(spotClientQueryOptions(partner, chainId, isDeveloperPlayground, apiUrl));
      signal.throwIfAborted();
      const native = isNativeAddress(inputCurrency.address);
      const wrappedToken = getWrappedNativeCurrency(chainId)?.address;
      const inputToken = native ? wrappedToken : inputCurrency.address;
      if (!inputToken) throw new Error("Wrapped native currency is unavailable");
      const priceOptions = spotTokenUsdQueryOptions(chainId, inputToken);
      const priceFn = priceOptions.queryFn;
      if (typeof priceFn !== "function") throw new Error("USD price request is unavailable");
      const inputPrice = await queryClient.fetchQuery({ ...priceOptions,
        queryFn: context => priceFn({ ...context, signal: AbortSignal.any([signal, context.signal]) }) });
      signal.throwIfAborted();
      assertMinimumQuoteValue(quote, MIN_SWAP_VALUE_USD, inputCurrency.decimals, inputPrice);
      const readTokenBalance = () => publicClient.readContract({ address: inputToken as `0x${string}`, abi: erc20Abi, functionName: "balanceOf", args: [account] });
      const completed: SwapStep[] = [];
      if (attempt.reuseConfirmedWrap) completed.push(SwapStep.WRAP);
      if (attempt.reuseConfirmedApproval) completed.push(SwapStep.APPROVE);
      const onWalletSubmitted = () => updateStore({ isAwaitingWallet: false });
      return executor.execute({
        client, signal, releaseWalletLock: attempt.releaseWalletLock,
        submitWithRecovery: createRecoverableSubmit({ account, chainId, partner, apiUrl }, "swap", {
          input: { address: inputCurrency.address, symbol: inputCurrency.symbol, decimals: inputCurrency.decimals, logoUrl: inputCurrency.logoUrl },
          output: { address: outputCurrency.address, symbol: outputCurrency.symbol, decimals: outputCurrency.decimals, logoUrl: outputCurrency.logoUrl },
        }),
        confirmedUpdate: attempt.confirmedUpdate,
        reuseConfirmedWrap: attempt.reuseConfirmedWrap,
        reuseConfirmedApproval: attempt.reuseConfirmedApproval,
        intent: { account, chainId, amount, inputToken, originalInputToken: inputCurrency.address, outputToken: outputCurrency.address, native },
        quote,
        validateQuote: candidate => assertMinimumQuoteValue(candidate, MIN_SWAP_VALUE_USD, inputCurrency.decimals, inputPrice),
        assertWallet: async () => {
          if (getSpotApiUrl(new URLSearchParams(window.location.search)) !== apiUrl) throw new Error("Swap API changed. Review a new quote before continuing.");
          const [accounts, activeChain] = await Promise.all([walletClient.getAddresses(), walletClient.getChainId()]);
          if (getSpotApiUrl(new URLSearchParams(window.location.search)) !== apiUrl) throw new Error("Swap API changed. Review a new quote before continuing.");
          if (activeChain !== chainId || accounts[0]?.toLowerCase() !== account.toLowerCase()) throw new Error("Wallet account or network changed. Review the swap again.");
        },
        hasAllowance: async () => BigInt(await getAllowance({ ownerAddress: account, tokenAddress: inputToken, spenderAddress: client.spenderAddress })) >= BigInt(amount),
        getWrappedBalance: async () => (await readTokenBalance()).toString(),
        hasInputBalance: async amountRaw => {
          const balance = native ? await publicClient.getBalance({ address: account }) : await readTokenBalance();
          return balance >= BigInt(amountRaw);
        },
        wrap: async amount => wrapNative({ amount, onSubmitted: wrapTxHash => {
          updateStore({ isAwaitingWallet: false, wrapTxHash });
          toasts.onWrapConfirming(wrapTxHash);
        } }),
        approve: async () => approveToken({ tokenAddress: inputToken, spenderAddress: client.spenderAddress, amount: maxUint256.toString(),
          onSubmitted: approvalTxHash => {
            updateStore({ isAwaitingWallet: false, approvalTxHash });
            toasts.onApproveConfirming(approvalTxHash);
          } }),
        sign: async ({ typedData, signerAddress }, signingQuote) => {
          attempt.quote = signingQuote;
          const outputAmount = toAmountUI(signingQuote.outAmount, outputCurrency.decimals);
          const { outputAmountUsd } = getQuoteValuation(signingQuote, inputCurrency.decimals, outputCurrency.decimals, inputPrice, quoteUsd.outputTokenUsdPrice);
          const review = attempt.progress.review;
          updateStore({ reviewedQuote: signingQuote, review: review && { ...review, outputAmount, outputAmountUsd } });
          toasts.onSwapRequest({ outputAmount, outputAmountUsd, minimumOutputAmount: toAmountUI(signingQuote.minAmountOut, outputCurrency.decimals) });
          const signature = await signTypedData({ domain: { ...typedData.domain }, types: typedData.types,
            primaryType: typedData.primaryType, message: { ...typedData.message }, account: signerAddress });
          onWalletSubmitted();
          toasts.onSwapConfirming();
          if (swapSubmissions.isCurrent(attempt.id)) attempt.onSigned();
          return signature;
        },
        onPlan: remaining => {
          const steps = [...completed, ...remaining.map(step => SwapStep[step])];
          updateStore({ steps, totalSteps: steps.length, currentStepIndex: completed.length });
        },
        onStep: (step, currentStepIndex) => {
          trackFunnel({ name: "wallet_step_requested", module: "SWAP", step: step === "WRAP" ? "wrap" : step === "APPROVE" ? "approve" : "sign" });
          updateStore({ currentStep: SwapStep[step], currentStepIndex: completed.length + currentStepIndex, isAwaitingWallet: true });
          if (step === "WRAP") toasts.onWrapRequest();
          else if (step === "APPROVE") toasts.onApproveRequest();
        },
        onWrapped: () => {
          updateStore({ confirmedWrappedInputAddress: inputToken, currentStep: undefined,
            currentStepIndex: (attempt.progress.currentStepIndex ?? 0) + 1 });
          void refreshTokenBalances(queryClient, chainId, account, [zeroAddress, inputToken]).catch(() => undefined);
          toasts.onWrapSuccess();
        },
        onApproved: () => {
          updateStore({ confirmedApproval: true, currentStep: undefined,
            currentStepIndex: (attempt.progress.currentStepIndex ?? 0) + 1 });
          void refreshTokenBalances(queryClient, chainId, account, [zeroAddress]).catch(() => undefined);
          toasts.onApproveSuccess();
        },
        onSubmitting: () => {
          useSwapStore.getState().resumeQuotesFor(attempt.id);
          attempt.submitting = true;
        },
        onSubmitted: (order: Order) => {
          trackFunnel({ name: "submission_succeeded", module: "SWAP" });
          swapSubmissions.track(attempt.id, chainId, order.id, apiUrl);
          useSwapActivity.getState().add({ kind: "spot", orderId: order.id, order, account, chainId, inputAmount,
            inputToken: { address: inputCurrency.address, symbol: inputCurrency.symbol, decimals: inputCurrency.decimals, logoUrl: inputCurrency.logoUrl },
            outputToken: { address: outputCurrency.address, symbol: outputCurrency.symbol, decimals: outputCurrency.decimals, logoUrl: outputCurrency.logoUrl },
            outputAmount: toAmountUI(attempt.quote.outAmount, outputCurrency.decimals), partner, apiUrl,
            inputSymbol: inputCurrency.symbol, outputSymbol: outputCurrency.symbol, createdAt: Date.now(), status: "pending" });
          updateStore({ orderId: order.id, order, isAwaitingWallet: false });
          void invalidateOrderQueries(queryClient, { partner, chainId, account, apiUrl });
          toasts.onSwapConfirming(order);
        },
      });
    },
    onSuccess: ({ order }, attempt) => {
      completeSwap(attempt, order);
    },
    onError: (error, attempt) => {
      const toasts = attempt.toasts;
      const updateStore = (progress: SwapAttempt["progress"]) => publishAttempt(attempt, progress);
      const confirmedWrappedInputAddress = attempt.progress.confirmedWrappedInputAddress;
      if (error instanceof SwapQuoteReapprovalRequiredError) {
        const quotedReview = attempt.progress.review;
        const canReview = swapSubmissions.isCurrent(attempt.id) && useBestTradeSwapStore.getState().isReviewOpen;
        if (canReview) {
          updateStore({
            status: undefined, currentStep: undefined, steps: undefined, totalSteps: undefined,
            isAwaitingWallet: false, error: undefined, reviewedQuote: error.quote,
            review: quotedReview && { ...quotedReview, outputAmount: toAmountUI(error.quote.outAmount, attempt.outputCurrency.decimals) },
            quoteReapproval: {
              previousMinimum: error.previousMinimum, currentMinimum: error.quote.minAmountOut,
            },
          });
          toasts.onQuoteChanged(true);
        } else {
          toasts.onQuoteChanged(false);
        }
        return;
      }
      const settledOrder = resolveSwapSettlementOrder(attempt.progress.order, error);
      if (settledOrder?.status === OrderStatus.Completed) {
        completeSwap(attempt, settledOrder);
        return;
      }
      const accepted = attempt.progress.orderId;
      const unconfirmed = error instanceof SwapSubmissionUncertainError ||
        (error instanceof OrderSettlementError && (error.reason === "unconfirmed" || error.reason === "aborted")) ||
        Boolean(accepted && !(error instanceof OrderSettlementError));
      trackFunnel({ name: accepted ? unconfirmed ? "settlement_unconfirmed" : "settlement_failed"
        : unconfirmed ? "submission_unconfirmed" : "submission_failed", module: "SWAP" });
      if (error instanceof OrderSettlementError && error.reason !== "aborted" && accepted &&
          accepted.toLowerCase() === error.orderId.toLowerCase()) {
        useSwapActivity.getState().settle(attempt.chainId, accepted, error.reason, settledOrder, attempt.apiUrl);
      }
      const message = accepted && !(error instanceof OrderSettlementError)
        ? "Swap status is uncertain. Check order history before retrying; the order may still fill."
        : error.message;
      const { steps, wrapTxHash, approvalTxHash, confirmedApproval } = attempt.progress;
      const pendingReceipt = !(error instanceof TransactionRevertedError) &&
        ((wrapTxHash && !confirmedWrappedInputAddress) || (approvalTxHash && !confirmedApproval));
      const retryStep = !attempt.submitting && !accepted && !unconfirmed && !pendingReceipt
        ? steps?.find(step => step === SwapStep.WRAP ? !confirmedWrappedInputAddress
          : step === SwapStep.APPROVE ? !confirmedApproval : true)
        : undefined;
      if (attempt.progress.isAwaitingWallet && !pendingReceipt && !attempt.submitting &&
          !accepted && !unconfirmed && isUserRejectedError(error)) {
        // Keep the reviewed quote and confirmed transactions for the next attempt.
        updateStore({ status: undefined, currentStep: undefined, steps: undefined, totalSteps: undefined,
          currentStepIndex: undefined, isAwaitingWallet: false, error: undefined });
        toasts.onTransactionRejected(swapSubmissions.isCurrent(attempt.id) && useBestTradeSwapStore.getState().isReviewOpen);
        return;
      }
      updateStore({ status: SwapStatus.FAILED, order: settledOrder,
        error: { message, submissionUncertain: unconfirmed, retryStep } });
      toasts.onSwapFailed(error instanceof OrderSettlementError ? error : new Error(message), settledOrder);
    },
    onSettled: (result, _error, attempt) => {
      publishAttempt(attempt, { isAwaitingWallet: false });
      attempt.releaseWalletLock();
      useSwapStore.getState().resumeQuotesFor(attempt.id);
      swapSubmissions.finish(attempt.id);
      void invalidateOrderQueries(queryClient, attempt);
      if (attempt.progress.orderId || attempt.progress.wrapTxHash || attempt.progress.approvalTxHash) {
        const order = result?.order ?? (attempt.progress.status === SwapStatus.SUCCESS ? attempt.progress.order : undefined);
        const extra = [attempt.inputCurrency.address, attempt.outputCurrency.address,
          ...(attempt.progress.wrapTxHash || attempt.progress.approvalTxHash ? [zeroAddress] : []),
          ...(isNativeAddress(attempt.inputCurrency.address) ? [getWrappedNativeCurrency(attempt.chainId)?.address] : []),
        ];
        if (order?.status === OrderStatus.Completed) {
          void refreshBalancesAfterFill(queryClient, attempt.chainId, attempt.account,
            [order.srcTokenAddress, order.dstTokenAddress], extra,
            `${order.id}:${order.srcAmountFilled}:${order.dstAmountFilled}`,
            order.fills.map(fill => fill.txHash));
        } else {
          void refreshTokenBalances(queryClient, attempt.chainId, attempt.account,
            [...extra, attempt.progress.order?.srcTokenAddress, attempt.progress.order?.dstTokenAddress]).catch(() => undefined);
        }
      }
    },
  });

  const onSwapBestTrade = useCallback((onSigned: () => void) => {
    if (executor.isBusy()) {
      toast.info("Confirm the pending wallet request before starting another submission.");
      return;
    }
    if (useBestTradeSwapStore.getState().status === SwapStatus.LOADING) return;
    const state = useBestTradeSwapStore.getState();
    const quote = state.reviewedQuote ?? trade;
    if (!inputCurrency || !outputCurrency || !quote || !account || !chainId) return;
    const reapproval = state.quoteReapproval;
    const retry = state.status === SwapStatus.FAILED && !!state.error?.retryStep;
    const resume = retry || !!reapproval || !!state.confirmedWrappedInputAddress || !!state.confirmedApproval;
    const prior = state.review;
    if (resume && (!prior || prior.chainId !== chainId || prior.account.toLowerCase() !== account.toLowerCase()
        || prior.inputCurrency.address.toLowerCase() !== inputCurrency.address.toLowerCase()
        || prior.outputCurrency.address.toLowerCase() !== outputCurrency.address.toLowerCase()
        || quote.originalQuote.request.partner !== partner)) {
      toast.error("The wallet, network, or swap changed. Close this review and start another swap.");
      return;
    }
    if ((quote.apiUrl ?? DEFAULT_SPOT_API_URL) !== apiUrl) {
      toast.error("Swap API changed. Close review and request a new quote.");
      return;
    }
    // Output-target quotes resolve to a fixed spend before review. Capture that
    // reviewed spend even if the live quote has refreshed in the background.
    const amount = quote.inAmount;
    const inputAmount = toAmountUI(amount, inputCurrency.decimals);
    try { assertSubmissionCanStart({ account, chainId, partner, apiUrl }); }
    catch (error) { toast.error(error instanceof Error ? error.message : String(error)); return; }
    const releaseWalletLock = acquireSubmissionLock();
    const abortController = new AbortController();
    const id = crypto.randomUUID();
    swapSubmissions.begin(id);
    useSwapStore.getState().pauseQuotesFor(id);
    const notifications = reviewToast.current?.isDeferred() ? reviewToast.current : createSubmissionToast({
      isModalOpen: () => useBestTradeSwapStore.getState().isReviewOpen,
      subscribe: listener => useBestTradeSwapStore.subscribe(listener),
    });
    reviewToast.current = notifications;
    const { inputAmountUsd, outputAmountUsd } = getQuoteValuation(quote, inputCurrency.decimals, outputCurrency.decimals, quoteUsd.inputTokenUsdPrice, quoteUsd.outputTokenUsdPrice);
    const toasts = createSwapToasts({ id: `swap-${id}`, inputSymbol: inputCurrency.symbol,
      outputSymbol: outputCurrency.symbol, inputAmount, outputAmount: toAmountUI(quote.outAmount, outputCurrency.decimals),
      outputAmountUsd, apiUrl,
      inputCurrency, outputCurrency, chainId, account, partner,
      minimumOutputAmount: toAmountUI(quote.minAmountOut, outputCurrency.decimals),
      publishToast: notifications.publish, publishSuccessToast: notifications.publishSuccess });
    const review = { inputCurrency: { ...inputCurrency }, outputCurrency: { ...outputCurrency }, inputAmount,
      outputAmount: toAmountUI(quote.outAmount, outputCurrency.decimals), inputAmountUsd, outputAmountUsd, chainId, account };
    toasts.onPreparing();
    trackFunnel({ name: "submit_requested", module: "SWAP" });
    const progress = {
      review,
      wrapTxHash: resume && state.confirmedWrappedInputAddress ? state.wrapTxHash : undefined,
      confirmedWrappedInputAddress: resume ? state.confirmedWrappedInputAddress : undefined,
      approvalTxHash: resume && state.confirmedApproval ? state.approvalTxHash : undefined,
      confirmedApproval: resume && state.confirmedApproval,
      steps: retry ? state.steps : undefined,
      currentStepIndex: retry ? state.currentStepIndex : 0,
    };
    updateStore({ ...progress, status: SwapStatus.LOADING, apiUrl, reviewedQuote: quote, currentStep: undefined,
      totalSteps: progress.steps?.length, txHash: undefined, orderId: undefined, order: undefined,
      error: undefined, quoteReapproval: undefined });
    swapBestTrade({ account, chainId, partner, apiUrl, quote: structuredClone(quote), inputCurrency: { ...inputCurrency },
      outputCurrency: { ...outputCurrency }, inputAmount, amount, signal: abortController.signal,
      id, toasts, progress, onSigned,
      confirmedUpdate: Boolean(reapproval),
      reuseConfirmedWrap: !!progress.confirmedWrappedInputAddress, reuseConfirmedApproval: progress.confirmedApproval,
      releaseWalletLock });
  }, [account, chainId, apiUrl, inputCurrency, outputCurrency, partner, quoteUsd.inputTokenUsdPrice, quoteUsd.outputTokenUsdPrice, swapBestTrade, trade, updateStore]);

  const reset = useCallback(() => {
    const id = swapSubmissions.current();
    if (id) {
      swapSubmissions.detach(id);
      useSwapStore.getState().resumeQuotesFor(id);
    }
    resetStore();
  }, [resetStore]);

  return useMemo(() => ({ onSwapBestTrade, status, isWalletBusy, totalSteps, currentStepIndex, txHash, reset }),
    [currentStepIndex, reset, status, isWalletBusy, onSwapBestTrade, totalSteps, txHash]);
};
