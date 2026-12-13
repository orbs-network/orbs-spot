"use client";

import { assertSubmissionCanStart, createRecoverableSubmit } from "@/lib/spot/submission-recovery";
import { getSpotApiUrl } from "@/lib/spot/api";
import { useRecentOrder } from "@/lib/spot/recent-order";
import { trackFunnel } from "@/lib/funnel-analytics";

import { toast } from "sonner";
import { TradeToastDetails } from "@/components/ui/trade-toast-details";
import orderToastStyles from "@/components/ui/order-fill-toast.module.css";
import { CREATE_ORDER_TOAST_ID } from "./constants";
import { useConnection } from "wagmi";
import { useQueryClient } from "@tanstack/react-query";
import { invalidateOrderQueries } from "@/lib/spot/queries";
import { useOrderSubmitFlowStore, useSwapStore } from "@/lib/hooks/store";
import { getWrappedNativeCurrency, toAmountUI } from "@/lib/utils";
import {
  createOrderExecutor,
  ExecutionPhase,
  ExecutionStatus,
  type ExecutionSnapshot,
} from "@/lib/spot/execution";
import { useOrderModel } from "./use-order-form";
import { useClient } from "./use-order-client";
import { useWalletInteractions } from "./hooks";
import { isUserRejectedError } from "@/lib/tx-rejection";
import { createElement, useCallback, useRef, useSyncExternalStore } from "react";
import { OrderStatus, OrderVariant, type Order } from "@orbs-network/spot-ui";
import { isNativeAddress } from "@/lib/spot/token-utils";
import { useSubmissionPreview } from "@/lib/submission-preview";
import { useActionHandlers } from "@/lib/hooks/use-action-handlers";
import { Field } from "@/lib/types";
import { getOrderDraftKey } from "@/lib/spot/form";
import { createOrderSubmissionManager } from "@/lib/spot/order-submissions";
import { acquireSubmissionLock, isSubmissionBusy, subscribeSubmissionLock } from "@/lib/spot/submission-lock";
import { formatDuration } from "./utils";
import { getFillTransactionHash } from "@/lib/swap/activity";
import { createSubmissionToast } from "@/lib/spot/submission-toast";
import { createLoadingToast } from "@/lib/loading-toast";
import { formatDisplayAmount } from "@/lib/token-display";
import { refreshBalancesAfterFill, refreshTokenBalances } from "@/lib/balance-client";
import { zeroAddress } from "viem";
import { notifyOrderFilled } from "@/lib/spot/fill-notifications";

// Every invocation owns its executor. Only the current review can publish into
// the form; closing it leaves the captured submission and its toast running.
const submissions = createOrderSubmissionManager((execution) =>
  useOrderSubmitFlowStore.setState({ execution: execution ?? { phase: ExecutionPhase.IDLE } }),
);

// Preflight errors occur before the executor publishes a phase snapshot.
class SubmissionPreflightError extends Error {}

type SubmissionView = "review" | "preparing" | "progress" | "success" | "failed" | "unconfirmed";

export function getOrderSubmissionView(snapshot: ExecutionSnapshot): SubmissionView {
  if (snapshot.phase === ExecutionPhase.UNCONFIRMED) return "unconfirmed";
  if (snapshot.status === ExecutionStatus.SUCCESS) return "success";
  if (snapshot.status === ExecutionStatus.FAILED || snapshot.error) return "failed";
  if (snapshot.status === ExecutionStatus.LOADING && snapshot.phase !== ExecutionPhase.REJECTED) {
    return snapshot.phase === ExecutionPhase.PREPARING || snapshot.phase === ExecutionPhase.IDLE ? "preparing" : "progress";
  }
  return "review";
}

// Call once in SubmitOrder and pass the result to its review/status components.
// This hook owns app state; lib/spot/execution.ts shows the wallet + SDK sequence.
export function useOrderExecution() {
  const deferredToast = useRef<ReturnType<typeof createSubmissionToast> | undefined>(undefined);
  const snapshot = useOrderSubmitFlowStore((state) => state.execution);
  const { form, inputToken, outputToken, market, input: orderInput } = useOrderModel();
  const { address, chainId } = useConnection();
  const client = useClient();
  const wallet = useWalletInteractions();
  const queryClient = useQueryClient();
  const { handleCurrencyChange } = useActionHandlers();
  const walletBusy = useSyncExternalStore(subscribeSubmissionLock, isSubmissionBusy, () => false);
  const returnToReview = useCallback(() => {
    if (submissions.isBusy()) return;
    const { pendingWrappedInputAddress, pendingWrappedContext, setPendingWrappedInputAddress } = useOrderSubmitFlowStore.getState();
    if (pendingWrappedInputAddress && chainId && pendingWrappedContext?.chainId === chainId &&
        pendingWrappedContext.account.toLowerCase() === address?.toLowerCase() &&
        isNativeAddress(inputToken?.address ?? "")) {
      // Wrapping is 1:1, so retain the reviewed amount, prices and schedule.
      useSwapStore.getState().setOrderInput(
        getOrderDraftKey(chainId, form.orderType, pendingWrappedInputAddress, outputToken?.address),
        orderInput,
      );
      handleCurrencyChange(pendingWrappedInputAddress, Field.INPUT);
    }
    setPendingWrappedInputAddress(undefined);
    submissions.reset();
  }, [address, chainId, form.orderType, handleCurrencyChange, inputToken?.address, orderInput, outputToken?.address]);
  const detachSubmission = useCallback(() => {
    submissions.detach();
    useOrderSubmitFlowStore.getState().setPendingWrappedInputAddress(undefined);
  }, []);

  const submitOrder = useCallback((onSubmitted?: () => void) => {
    const executionClient = client.data;
    const submissionToast = deferredToast.current?.isDeferred()
      ? deferredToast.current
      : createSubmissionToast({
        isModalOpen: () => useOrderSubmitFlowStore.getState().isReviewOpen,
        subscribe: listener => useOrderSubmitFlowStore.subscribe(listener),
      });
    deferredToast.current = submissionToast;
    const submit = async () => {
      let releaseWallet: (() => void) | undefined;
      let submission: ReturnType<typeof submissions.start> | undefined;
      let toastId: string | undefined;
      let executionError: string | undefined;
      let lastWalletStep: "wrap" | "approve" | "sign" | undefined;
      let confirmedWrappedSymbol: string | undefined;
      let wrapTxHash: string | undefined;
      let approvalTxHash: string | undefined;
      let fillTxHash: string | undefined;
      let acceptedOrder: Order | undefined;
      const toastInput = inputToken && { token: { ...inputToken }, amount: form.inputAmount.ui };
      const toastOutput = outputToken && { token: { ...outputToken }, amount: form.outputAmount.ui };
      const transactions = () => [
        ...(wrapTxHash ? [{ label: "Wrap transaction", hash: wrapTxHash }] : []),
        ...(approvalTxHash ? [{ label: "Approval transaction", hash: approvalTxHash }] : []),
        ...(fillTxHash ? [{ label: "Order fill transaction", hash: fillTxHash }] : []),
      ];
      const publishPreview = (title: string, status: "pending" | "success" | "error", message?: string) => {
        if (!toastId || !chainId) return;
        useSubmissionPreview.getState().upsert({ id: toastId, kind: "order", title, status, message,
          input: toastInput, output: toastOutput, chainId, account: address, partner: executionClient?.partner, apiUrl: executionClient?.apiUrl,
          order: acceptedOrder, transactions: transactions(), details: [
            { label: "Order type", value: form.orderType.replaceAll("_", " ") },
            { label: "Trades", value: String(form.trades.totalTrades) },
            { label: "Order duration", value: formatDuration(form.schedule.durationMillis) },
            ...(form.trades.totalTrades > 1 ? [{ label: "Trade interval", value: formatDuration(form.schedule.fillDelayMillis) }] : []),
            { label: "Minimum per trade", value: `${formatDisplayAmount(form.trades.minOutputAmountPerTrade.ui)} ${outputToken?.symbol ?? ""}` },
            ...(!form.values.isMarketOrder ? [{ label: "Limit price", value: `${formatDisplayAmount(toAmountUI(form.values.limitPrice, outputToken?.decimals))} ${outputToken?.symbol ?? ""} per ${inputToken?.symbol ?? "token"}` }] : []),
            ...(form.values.triggerPrice && form.values.triggerPrice !== "0" ? [{ label: "Trigger price", value: `${formatDisplayAmount(toAmountUI(form.values.triggerPrice, outputToken?.decimals))} ${outputToken?.symbol ?? ""} per ${inputToken?.symbol ?? "token"}` }] : []),
          ],
        });
      };
      const toastDetails = (message?: string) => createElement(TradeToastDetails, {
        input: toastInput,
        output: toastOutput,
        message,
        chainId,
        transactions: transactions(),
      }, toastOutput ? "Output amount is estimated." : undefined);
      try {
        if (submissions.isBusy())
          throw new SubmissionPreflightError(
            "An order is already being submitted. Wait for it to finish.",
          );
        if (!address || !chainId)
          throw new SubmissionPreflightError(
            "Connect a wallet before submitting an order.",
          );
        if (!executionClient)
          throw new SubmissionPreflightError(
            "Order configuration is not ready. Wait for it to load or retry.",
          );
        if (!inputToken || !outputToken)
          throw new SubmissionPreflightError(
            "Select both tokens before submitting an order.",
          );
        if (market.isLoading)
          throw new SubmissionPreflightError(
            "Wait for market data before submitting an order.",
          );
        if (market.noLiquidity)
          throw new SubmissionPreflightError(
            "No liquidity is available for this token pair.",
          );
        if (market.error || !market.value)
          throw new SubmissionPreflightError(
            "A current Spot quote is required. Retry the quote before submitting.",
          );
        if (!form.canSubmit)
          throw new SubmissionPreflightError(
            "Resolve the order inputs before submitting.",
          );

        const submissionScope = { account: address, chainId, partner: executionClient.partner, apiUrl: executionClient.apiUrl };
        try { assertSubmissionCanStart(submissionScope); }
        catch (error) { throw new SubmissionPreflightError(error instanceof Error ? error.message : String(error)); }
        releaseWallet = acquireSubmissionLock();
        submission = submissions.start();
        const currentSubmission = submission;
        toastId = `${CREATE_ORDER_TOAST_ID}-${submission.id}`;
        const currentToastId = toastId;
        const loadingToast = createLoadingToast(currentToastId);
        const wrappedNativeToken = getWrappedNativeCurrency(chainId);
        const executor = createOrderExecutor((execution) => {
          const walletStep = execution.phase === ExecutionPhase.WRAPPING ? "wrap"
            : execution.phase === ExecutionPhase.APPROVING ? "approve"
            : execution.phase === ExecutionPhase.SIGNING ? "sign" : undefined;
          if (walletStep && walletStep !== lastWalletStep) {
            lastWalletStep = walletStep;
            trackFunnel({ name: "wallet_step_requested", product: "advanced", step: walletStep });
          }
          // No wallet prompt remains once signing finishes. The next order may
          // start while this request is being accepted by the server.
          if (execution.phase === ExecutionPhase.SUBMITTING) {
            releaseWallet?.();
            releaseWallet = undefined;
          }
          // Close while the last pending snapshot is still visible. The success
          // snapshot would otherwise flash during the dialog's exit transition.
          if (execution.phase === ExecutionPhase.SUCCESS && currentSubmission.isCurrent()) onSubmitted?.();
          currentSubmission.publish(execution);
          wrapTxHash = execution.wrapTxHash ?? wrapTxHash;
          approvalTxHash = execution.approvalTxHash ?? approvalTxHash;
          if (execution.phase === ExecutionPhase.WRAPPING && execution.currentStepIndex === 1 &&
              execution.wrapTxHash && wrappedNativeToken) {
            // Retain confirmed funds for this operation even after its review
            // closes. A late rejection must still explain how to use them.
            confirmedWrappedSymbol = wrappedNativeToken.symbol ?? "the wrapped token";
            if (currentSubmission.isCurrent()) {
              useOrderSubmitFlowStore.getState().setPendingWrappedInputAddress(wrappedNativeToken.address, {
                account: address,
                chainId,
              });
            }
          }
          if (execution.status === ExecutionStatus.LOADING) {
            const instruction = execution.phase === ExecutionPhase.SIGNING ? "Confirm the signature in your wallet."
              : execution.phase === ExecutionPhase.WRAPPING ? execution.wrapTxHash ? "Confirming wrapping" : "Confirm wrapping in your wallet."
              : execution.phase === ExecutionPhase.APPROVING ? execution.approvalTxHash ? "Confirming approval" : "Confirm approval in your wallet."
              : execution.phase === ExecutionPhase.SUBMITTING ? "Placing your order"
              : "Checking token allowance";
            publishPreview("Creating order", "pending", instruction);
            submissionToast.publish(() => loadingToast.show("Creating order", { description: toastDetails(instruction) }));
          } else if (execution.phase === ExecutionPhase.REJECTED) {
            publishPreview("Order not placed", "error", "Request declined in your wallet.");
            if (!confirmedWrappedSymbol && !wrapTxHash && !approvalTxHash) submissionToast.publish(() => toast.dismiss(currentToastId));
          } else if (execution.error) {
            executionError = execution.error.message;
          }
        });
        // Capture the form and wallet scope once, before the first wallet request.
        trackFunnel({ name: "submit_requested", product: "advanced" });
        const order = await executor.submit({
          client: executionClient,
          wallet: {
            ...wallet,
            assertContext: async (account, chainId) => {
              const assertApi = () => {
                if (getSpotApiUrl(new URLSearchParams(window.location.search)) !== executionClient.apiUrl) {
                  throw new Error("Spot API changed. Review the order again before continuing.");
                }
              };
              assertApi();
              await wallet.assertContext(account, chainId);
              assertApi();
            },
          },
          account: address,
          form,
          inputToken,
          outputToken,
          wrappedNativeToken,
          submitWithRecovery: createRecoverableSubmit(submissionScope, "advanced"),
        });
        trackFunnel({ name: "submission_succeeded", product: "advanced" });
        useRecentOrder.getState().add({ ...order, apiUrl: executionClient.apiUrl });
        fillTxHash = getFillTransactionHash(order);
        acceptedOrder = order;
        publishPreview("Order placed", "success");
        submissionToast.publishSuccess(() => toast.success("Order placed", { id: currentToastId, description: toastDetails(), duration: 30_000, closeButton: true, classNames: { toast: orderToastStyles.toast } }));
        if (order.type !== OrderVariant.SWAP && order.status === OrderStatus.Completed) {
          notifyOrderFilled(order, executionClient.apiUrl, { input: inputToken, output: outputToken });
        }
        // A refresh failure must not turn an accepted order into a failed submission.
        void invalidateOrderQueries(queryClient, { partner: executionClient.partner, apiUrl: executionClient.apiUrl, chainId, account: address }).catch(() => undefined);
      } catch (error) {
        const unconfirmed = error instanceof Error && error.name === "SubmissionUnconfirmedError";
        trackFunnel({ name: unconfirmed ? "submission_unconfirmed" : "submission_failed", product: "advanced" });
        const wrappedGuidance = confirmedWrappedSymbol
          ? `Your input was wrapped to ${confirmedWrappedSymbol}. Select ${confirmedWrappedSymbol} for your next order.`
          : undefined;
        if (isUserRejectedError(error) && !executionError) {
          publishPreview("Order not placed", "error", wrappedGuidance ?? "Request declined in your wallet.");
          if (wrappedGuidance || wrapTxHash || approvalTxHash) {
            submissionToast.publish(() => toast.info("Order not placed", {
              id: toastId,
              description: toastDetails(wrappedGuidance ?? "Request declined in your wallet."),
              duration: 20_000,
              closeButton: true,
            }));
          } else if (toastId) {
            submissionToast.publish(() => toast.dismiss(toastId));
          }
          return;
        }
        const message = executionError ?? (error instanceof Error ? error.message : String(error));
        const title = unconfirmed ? "Order submission unconfirmed" : "Order submission failed";
        publishPreview(title, "error", wrappedGuidance ? `${message} ${wrappedGuidance}` : message);
        submissionToast.publish(() => toast.error(title, {
          id: toastId,
          description: toastDetails(wrappedGuidance ? `${message} ${wrappedGuidance}` : message),
          duration: wrappedGuidance ? 20_000 : 8_000,
          closeButton: true,
        }));
        // Execution errors already have a failed snapshot. Validation can fail
        // before execution starts, so publish it for the same inline error UI.
        if (error instanceof SubmissionPreflightError && !submissions.isBusy()) {
          useOrderSubmitFlowStore.setState({ execution: {
            phase: ExecutionPhase.FAILED,
            status: ExecutionStatus.FAILED,
            error: { message: error.message },
            form, inputToken, outputToken, chainId,
          } });
        }
      } finally {
        releaseWallet?.();
        submission?.complete();
        if (address && chainId && (wrapTxHash || approvalTxHash || acceptedOrder?.fills.length)) {
          const extra = [inputToken?.address, outputToken?.address,
            ...(wrapTxHash || approvalTxHash ? [zeroAddress] : []),
            ...(wrapTxHash ? [getWrappedNativeCurrency(chainId)?.address] : []),
          ];
          if (acceptedOrder?.fills.length) {
            void refreshBalancesAfterFill(queryClient, chainId, address,
              [acceptedOrder.srcTokenAddress, acceptedOrder.dstTokenAddress], extra,
              `${acceptedOrder.id}:${acceptedOrder.srcAmountFilled}:${acceptedOrder.dstAmountFilled}`,
              acceptedOrder.fills.map(fill => fill.txHash));
          } else {
            void refreshTokenBalances(queryClient, chainId, address, extra).catch(() => undefined);
          }
        }
      }
    };
    // Each submission reports its own outcome. It is never retried automatically.
    void submit();
  }, [address, chainId, client.data, form, inputToken, market, outputToken, queryClient, wallet]);
  const isSubmitting = snapshot.status === ExecutionStatus.LOADING;
  // Keep the executor's actual status intact. The view only decides which UI
  // to show, including a button loader while allowance is being checked.
  const view = getOrderSubmissionView(snapshot);

  const reviewDisabled = isSubmitting || !address || !client.data || !inputToken || !outputToken ||
    !form.canSubmit || market.noLiquidity || market.isLoading || Boolean(market.error) || !market.value;
  return {
    ...snapshot,
    view,
    submitOrder,
    inputToken: snapshot.inputToken ?? inputToken,
    outputToken: snapshot.outputToken ?? outputToken,
    isSubmitting,
    reviewDisabled,
    submitDisabled: reviewDisabled || walletBusy,
    walletBusy,
    quoteLoading: client.isLoading || market.isLoading,
    returnToReview,
    detachSubmission,
  };
}

export type OrderExecution = ReturnType<typeof useOrderExecution>;
