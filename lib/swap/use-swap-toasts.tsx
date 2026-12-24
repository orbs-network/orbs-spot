"use client";
import { approvalTokenSymbol } from "@/lib/spot/token-utils";

import { OrderSettlementError } from "./settlement.ts";

import { getWrappedNativeCurrency } from "@/lib/utils";
import { toast } from "sonner";
import { OrderStatus, type Order, type Token } from "@orbs-network/spot-ui";
import { dismissTransactionRejectedToast } from "@/lib/tx-rejection";
import { TradeToastDetails, type ToastTransaction } from "@/components/ui/trade-toast-details";
import { showSwapSuccessToast } from "@/components/ui/swap-success-toast";
import { getFillTransactionHash, resolveSwapSettlementOrder } from "./activity";
import { useSubmissionPreview, type SubmissionPreview } from "@/lib/submission-preview";
import { formatDisplayAmount } from "@/lib/token-display";
import { createLoadingToast } from "@/lib/loading-toast";
import { getSwapReceipt } from "./receipt";

const SLIPPAGE_RETRY_HINT =
  "Increasing Max slippage in settings may help your swap go through if prices move, but you could receive less.";

const getReadableSwapError = (error: unknown) => {
  if (!(error instanceof Error)) return "The swap could not be completed. Please try again.";
  if (/slippage (?:tolerance )?(?:exceeded|too low)|price moved beyond|insufficient output amount/i.test(error.message)) {
    return `Try a fresh quote. ${SLIPPAGE_RETRY_HINT}`;
  }
  if (/^(Quote|Wallet|Swap confirmation|Swap status)/.test(error.message) || /history|cancelled|expired|unconfirmed|tracking|wrapped/i.test(error.message)) return error.message;
  const message = error.message.toLowerCase();
  if (message.includes("quote")) return "The quote expired or could not be refreshed. Try again with a fresh quote.";
  if (message.includes("allowance") || message.includes("approval")) return "Token approval did not complete. Please try approving again.";
  if (message.includes("insufficient")) return "The wallet does not have enough balance for this swap.";
  if (message.includes("network") || message.includes("fetch")) return "Network request failed. Check your connection and try again.";
  return "The swap could not be completed. Please try again.";
};

/** Each submission owns a toast and immutable labels, independent of the next draft. */
export function createSwapToasts({ id, inputSymbol, outputSymbol, inputAmount, outputAmount, outputAmountUsd, inputCurrency, outputCurrency, chainId, account, partner, apiUrl, minimumOutputAmount, publishToast = show => show(), publishSuccessToast = publishToast }: {
  id: string;
  inputSymbol: string;
  outputSymbol: string;
  inputAmount: string;
  outputAmount?: string;
  outputAmountUsd?: string;
  inputCurrency?: Token;
  outputCurrency?: Token;
  chainId: number;
  account?: string;
  partner?: string;
  apiUrl?: string;
  minimumOutputAmount?: string;
  publishToast?: (show: () => void) => void;
  publishSuccessToast?: (show: () => void) => void;
}) {
  const approvalSymbol = approvalTokenSymbol(inputCurrency?.address, inputSymbol, getWrappedNativeCurrency(chainId)?.symbol);
  const input = { token: inputCurrency ? { ...inputCurrency } : { symbol: inputSymbol }, amount: inputAmount };
  const output = { token: outputCurrency ? { ...outputCurrency } : { symbol: outputSymbol }, amount: outputAmount };
  const outputDecimals = outputCurrency?.decimals;
  const receivedAmount = (order?: Order) => outputDecimals !== undefined ? getSwapReceipt({
    quotedOutputAmount: outputAmount ?? "",
    quotedOutputAmountUsd: outputAmountUsd,
    receivedAmountRaw: order?.dstAmountFilled,
    outputDecimals,
  }).receivedAmount : undefined;
  const transactions = new Map<string, string>();
  const loadingToast = createLoadingToast(id);
  let acceptedOrder: Order | undefined;
  const publishPreview = (title: string, status: SubmissionPreview["status"], message?: string, order?: Order) => {
    acceptedOrder = order ?? acceptedOrder;
    useSubmissionPreview.getState().upsert({ id, kind: "swap", title, status, message, input,
      output, swapQuote: outputAmount !== undefined ? { outputAmount, outputAmountUsd } : undefined,
      chainId, account: account ?? acceptedOrder?.maker, partner, apiUrl, order: acceptedOrder,
      transactions: Array.from(transactions, ([label, hash]) => ({ label, hash })),
      details: minimumOutputAmount ? [{ label: "Minimum received", value: `${formatDisplayAmount(minimumOutputAmount)} ${outputSymbol}` }] : undefined,
    });
  };
  const rememberTransaction = (label: string, hash?: string) => {
    if (hash) transactions.set(label, hash);
  };
  const details = (message?: string, visibleTransactions = Array.from(transactions, ([label, hash]): ToastTransaction => ({ label, hash }))) => {
    return <TradeToastDetails
      input={input}
      output={output}
      message={message}
      chainId={chainId}
      transactions={visibleTransactions}
    />;
  };
  const loading = (title: string, message?: string, visibleTransactions?: ToastTransaction[]) => {
    publishPreview(title, "pending", message);
    publishToast(() => loadingToast.show(title, { description: details(message, visibleTransactions) }));
  };
  const success = (txHash?: string, order?: Order) => {
    rememberTransaction("Swap transaction", txHash ?? (order && getFillTransactionHash(order)));
    const actualOutput = receivedAmount(order);
    const message = actualOutput === undefined ? "Received amount unavailable." : undefined;
    publishPreview("Swap completed", "success", message, order);
    publishSuccessToast(() => showSwapSuccessToast({
      id,
      input,
      output: actualOutput !== undefined ? { ...output, amount: actualOutput } : undefined,
      message,
      chainId,
      transactions: Array.from(transactions, ([label, hash]): ToastTransaction => ({ label, hash })),
    }));
  };
  return {
    dismissPendingToasts: () => publishToast(() => toast.dismiss(id)),
    onPreparing: () => loading("Preparing swap"),
    onWrapRequest: () => loading(`Wrapping ${inputSymbol}`, "Confirm the transaction in your wallet."),
    onWrapConfirming: (hash?: string) => {
      rememberTransaction("Wrap transaction", hash);
      loading(`Wrapping ${inputSymbol}`, "Waiting for confirmation");
    },
    onWrapSuccess: () => loading("Preparing swap"),
    onApproveRequest: () => loading(`Approving ${approvalSymbol}`, "Confirm token spending in your wallet."),
    onApproveConfirming: (hash?: string) => {
      rememberTransaction("Approval transaction", hash);
      loading(`Approving ${approvalSymbol}`, "Waiting for confirmation");
    },
    onApproveSuccess: () => loading("Preparing swap"),
    onSwapRequest: (quote: { outputAmount: string; outputAmountUsd?: string; minimumOutputAmount: string }) => {
      outputAmount = quote.outputAmount;
      output.amount = quote.outputAmount;
      outputAmountUsd = quote.outputAmountUsd;
      minimumOutputAmount = quote.minimumOutputAmount;
      loading("Swap in progress", "Confirm the signature in your wallet.", []);
    },
    onSwapConfirming: (order?: Order) => {
      acceptedOrder = order ?? acceptedOrder;
      rememberTransaction("Swap transaction", order && getFillTransactionHash(order));
      loading("Swap in progress", undefined, []);
    },
    onSwapSuccess: success,
    onQuoteChanged: (reviewOpen: boolean) => {
      const message = "Minimum received decreased. Review a new quote before signing.";
      publishPreview("Quote changed", "error", message);
      if (reviewOpen) publishToast(() => toast.dismiss(id));
      else publishToast(() => toast.info("Quote changed", { id, description: details(message) }));
    },
    onSwapFailed: (error: unknown, order?: Order) => {
      order = resolveSwapSettlementOrder(order ?? acceptedOrder, error);
      if (order?.status === OrderStatus.Completed) {
        success(undefined, order);
        return;
      }
      rememberTransaction("Swap transaction", order && getFillTransactionHash(order));
      const expired = order?.status === OrderStatus.Expired || (!order && error instanceof OrderSettlementError && error.reason === "expired");
      if (expired) transactions.clear();
      const message = expired ? `Your swap expired. Try a fresh quote. ${SLIPPAGE_RETRY_HINT}`
        : order?.status === OrderStatus.Cancelled ? "Swap order was cancelled." : getReadableSwapError(error);
      const title = order?.status === OrderStatus.Open ? "Swap status uncertain" : "Failed to swap";
      publishPreview(title, expired ? "expired" : "error", message, order);
      publishToast(() => toast.error(title, {
        id, description: details(message), duration: 12_000, closeButton: true,
      }));
    },
    onTransactionRejected: (reviewOpen: boolean) => {
      publishPreview("Swap not submitted", "error", "Request declined in your wallet.");
      publishToast(() => {
        if (!reviewOpen && transactions.size) toast.info("Swap not submitted", {
          id, description: details("Request declined in your wallet."), duration: 12_000, closeButton: true,
        });
        else dismissTransactionRejectedToast({ id });
      });
    },
  };
}
