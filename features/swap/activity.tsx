"use client";

import { useEffect, useMemo, useSyncExternalStore } from "react";
import { OrderStatus, type SpotClient } from "@orbs-network/spot-ui";
import { useQueries, useQueryClient, type QueryClient, type UseQueryResult } from "@tanstack/react-query";
import { useConnection } from "wagmi";
import { SUPPORTED_CHAINS } from "@/lib/consts";
import { useBestTradeSwapStore } from "@/lib/hooks/store";
import { SwapStatus } from "@/lib/types";
import { getFillTransactionHash, getSwapActivityApiUrl, getSwapActivityId, resolveSwapSettlementOrder, useSwapActivity, type SwapActivity, type SpotSwapActivity } from "@/lib/swap/activity";
import { swapOrderKey, swapSubmissions } from "@/lib/swap/submissions";
import { createSwapToasts } from "@/lib/swap/use-swap-toasts";
import { OrderSettlementError, watchOrder } from "@/lib/swap/settlement";
import { spotClientQueryOptions } from "@/lib/spot/queries";
import { getActiveSpotPartner } from "@/lib/partners/spot";
import { DEFAULT_SPOT_API_URL } from "@/lib/spot/api";
import { refreshBalancesAfterFill, refreshTokenBalances } from "@/lib/balance-client";
import { zeroAddress } from "viem";

const supportedChains = new Set<number>(SUPPORTED_CHAINS.map(chain => chain.id));
const legacyReceiptTimeoutMillis = 24 * 60 * 60 * 1_000;
const completedResults = (results: UseQueryResult<SwapActivity>[]) =>
  results.flatMap(result => result.data && result.data.status !== "pending" ? [result.data] : []);

async function trackSpotSwap(item: SpotSwapActivity, signal: AbortSignal, queryClient: QueryClient): Promise<SpotSwapActivity> {
  let order = item.order;
  const apiUrl = getSwapActivityApiUrl(item);
  const toasts = createSwapToasts({ id: `recovered-swap-${swapOrderKey(item.chainId, item.orderId, apiUrl)}`,
    inputSymbol: item.inputSymbol, outputSymbol: item.outputSymbol, inputAmount: item.inputAmount,
    inputCurrency: item.inputToken, outputCurrency: item.outputToken, outputAmount: item.outputAmount, chainId: item.chainId,
    account: item.account, partner: item.partner, apiUrl });
  toasts.onSwapConfirming(order);
  try {
    // Let watchOrder resolve terminal or timed-out entries before loading their old client.
    const client: Pick<SpotClient, "chainId" | "getOrder"> = {
      chainId: item.chainId,
      async getOrder(params) {
        const sdk = await queryClient.fetchQuery(spotClientQueryOptions(item.partner ?? getActiveSpotPartner(), item.chainId, false, apiUrl));
        params.signal?.throwIfAborted();
        return sdk.getOrder(params);
      },
    };
    for await (const current of watchOrder({ client, order, signal })) {
      order = current;
      if (order.status === OrderStatus.Open) toasts.onSwapConfirming(order);
    }
    if (order.status !== OrderStatus.Completed) throw new Error("Swap fill has not been confirmed");
    const txHash = getFillTransactionHash(order);
    toasts.onSwapSuccess(txHash, order);
    return { ...item, order, txHash, status: "confirmed" };
  } catch (error) {
    // Query disposal stops local tracking. It does not cancel the accepted order.
    if (signal.aborted || !(error instanceof OrderSettlementError) || error.reason === "aborted") {
      toasts.dismissPendingToasts();
      throw error;
    }
    order = resolveSwapSettlementOrder(order, error) ?? order;
    toasts.onSwapFailed(error, order);
    return { ...item, order, txHash: getFillTransactionHash(order), status: error.reason };
  }
}

async function trackSwap(item: SwapActivity, signal: AbortSignal, queryClient: QueryClient): Promise<SwapActivity> {
  if (item.kind === "spot") return trackSpotSwap(item, signal, queryClient);
  try {
    const response = await fetch(`/api/transaction-receipt?chainId=${item.chainId}&hash=${item.hash}`, { signal });
    if (response.status === 202) return { ...item, status: Date.now() - item.createdAt >= legacyReceiptTimeoutMillis ? "unconfirmed" : "pending" };
    if (!response.ok) throw new Error("Confirmation unavailable");
    const receipt = await response.json();
    if (receipt.status !== "success" && receipt.status !== "reverted") throw new Error("Invalid receipt");
    return { ...item, status: receipt.status === "success" ? "confirmed" : "reverted" };
  } catch (error) {
    if (!signal.aborted && Date.now() - item.createdAt >= legacyReceiptTimeoutMillis) return { ...item, status: "unconfirmed" };
    throw error;
  }
}

export function PendingSwapMonitor() {
  const queryClient = useQueryClient();
  useEffect(() => { void useSwapActivity.persist.rehydrate(); }, []);
  const activeHash = useBestTradeSwapStore(state => state.status === SwapStatus.LOADING ? state.txHash : undefined);
  const activeOrderId = useBestTradeSwapStore(state => state.status === SwapStatus.LOADING ? state.orderId : undefined);
  const activeApiUrl = useBestTradeSwapStore(state => state.apiUrl ?? DEFAULT_SPOT_API_URL);
  const { address } = useConnection();
  const items = useSwapActivity(state => state.items);
  const activeOrders = useSyncExternalStore(swapSubmissions.subscribe, swapSubmissions.getOrderKeys, swapSubmissions.getServerOrderKeys);
  const pending = useMemo(() => items.filter(item => item.account.toLowerCase() === address?.toLowerCase()
    && item.status === "pending" && supportedChains.has(item.chainId)
    && (item.kind === "spot"
      ? (item.orderId !== activeOrderId || getSwapActivityApiUrl(item) !== activeApiUrl)
        && !activeOrders.includes(swapOrderKey(item.chainId, item.orderId, getSwapActivityApiUrl(item)))
      : item.hash !== activeHash)), [items, address, activeHash, activeOrderId, activeApiUrl, activeOrders]);
  const completed = useQueries({ combine: completedResults, queries: pending.map(item => ({
    queryKey: ["persisted-swap-status", item.kind ?? "transaction", item.chainId, getSwapActivityId(item), getSwapActivityApiUrl(item)],
    queryFn: ({ signal }: { signal: AbortSignal }) => trackSwap(item, signal, queryClient),
    staleTime: item.kind === "spot" ? Infinity : 10_000,
    // One host tracker polls Spot orders serially through deadline + 60 seconds.
    refetchInterval: item.kind === "spot" ? false as const : 15_000,
    retry: item.kind === "spot" ? false as const : 1,
  })) });
  useEffect(() => {
    for (const result of completed) {
      const activity = useSwapActivity.getState();
      const identity = getSwapActivityId(result);
      // Cached results and Strict Mode replay must not settle/invalidate twice.
      if (result.status !== "pending" && activity.items.some(item => item.chainId === result.chainId
        && getSwapActivityId(item) === identity && getSwapActivityApiUrl(item) === getSwapActivityApiUrl(result)
        && item.status === "pending")) {
        activity.settle(result.chainId, identity, result.status, result.kind === "spot" ? result.order : undefined, getSwapActivityApiUrl(result));
        const input = result.inputToken?.address ?? (result.kind === "spot" ? result.order.srcTokenAddress : undefined);
        const output = result.outputToken?.address ?? (result.kind === "spot" ? result.order.dstTokenAddress : undefined);
        if (input && output) {
          const pair = result.kind === "spot" ? [result.order.srcTokenAddress, result.order.dstTokenAddress] : [input, output];
          const extra = [input, output, zeroAddress];
          if (result.status === "confirmed") {
            const eventId = result.kind === "spot" ? `${result.order.id}:${result.order.srcAmountFilled}:${result.order.dstAmountFilled}` : result.hash;
            const hashes = result.kind === "spot" ? result.order.fills.map(fill => fill.txHash) : [result.hash];
            void refreshBalancesAfterFill(queryClient, result.chainId, result.account, pair, extra, eventId, hashes);
          } else {
            void refreshTokenBalances(queryClient, result.chainId, result.account, [...pair, ...extra]).catch(() => undefined);
          }
        } else {
          // Older stored activity may not contain token addresses.
          void queryClient.invalidateQueries({ queryKey: ["balances", result.chainId, result.account.toLowerCase()] });
        }
        void queryClient.invalidateQueries({ predicate: query => query.queryKey[0] === "spot-orders"
          && query.queryKey[3] === result.account.toLowerCase()
          && query.queryKey[4] === getSwapActivityApiUrl(result) });
      }
    }
  }, [completed, queryClient]);
  return null;
}
