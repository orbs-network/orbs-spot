"use client";

import {
  OrderStatus,
  type Order,
  type Token,
  type Partners,
} from "@orbs-network/spot-ui";
import {
  useQuery,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { createElement, useEffect, useMemo, useRef, useState } from "react";
import { useConnection } from "wagmi";
import { useDataChainId } from "@/lib/hooks/use-data-chain-id";
import { spotClientQueryOptions, spotKeys } from "@/lib/spot/queries";
import { useHistoryOrdersQuery } from "@/lib/hooks/use-history-orders-query";
import { isMockOrder } from "@/lib/spot/mock-orders";
import { watchCancelledOrder } from "@/lib/spot/cancel-status";
import { useOrderCancelling } from "@/lib/spot/use-order-cancelling";
import { cancelOrder as cancelSdkOrder } from "@/lib/spot/cancellation";
import { describeOrder } from "@/lib/spot/history";
import type { HistoryOrder } from "@/lib/spot/order-tokens";
import { toast } from "sonner";
import { refreshBalancesAfterFill, refreshTokenBalances } from "@/lib/balance-client";
import {
  isUserRejectedError,
  dismissTransactionRejectedToast,
} from "@/lib/tx-rejection";
import { CANCEL_ORDER_TOAST_ID } from "./constants";
import { useWalletInteractions } from "./hooks";
import { useSpotPartner } from "@/lib/hooks/use-spot-partner";
import { useSpotPartnerChains } from "@/lib/hooks/use-spot-partner-chains";
import { TradeToastDetails } from "@/components/ui/trade-toast-details";
import type { SpotWalletPort } from "@/lib/spot/execution";
import { useSubmissionPreview, type SubmissionPreview } from "@/lib/submission-preview";
import { createLoadingToast } from "@/lib/loading-toast";
import { useSpotApiUrl } from "@/lib/hooks/use-spot-api-url";
import { DEFAULT_SPOT_API_URL } from "@/lib/spot/api";
import { zeroAddress } from "viem";
import { getOrderFillEvents } from "@/lib/spot/fill-events";
import { useRecentOrder } from "@/lib/spot/recent-order";
import { notifyOrderFilled } from "@/lib/spot/fill-notifications";
import { useDeveloperMode } from "@/lib/hooks/use-developer-mode";

export function useClient(requestedChainId?: number, enabled = true) {
  const connectedChainId = useDataChainId();
  const chainId = requestedChainId ?? connectedChainId;
  const { partner, chains } = useSpotPartnerChains(enabled);
  const apiUrl = useSpotApiUrl();
  const { isDeveloperPlayground } = useDeveloperMode();
  return useQuery({
    ...spotClientQueryOptions(partner, chainId, isDeveloperPlayground, apiUrl),
    enabled: enabled && chains.some((chain) => chain.id === chainId),
  });
}

const EMPTY_ORDERS: HistoryOrder[] = [];
export function useOrders(enabled = true) {
  const chainId = useDataChainId();
  const query = useHistoryOrdersQuery(enabled);
  const orders = useMemo(() => query.data?.filter(order => order.chainId === chainId) ?? EMPTY_ORDERS, [query.data, chainId]);
  const data = useMemo(() => ({ all: orders }), [orders]);
  return {
    ...query,
    data,
  };
}

/** One observer on the existing form, independent of form-input subscriptions. */
export function useHistoryNotifications(orders?: Order[], { notify = true, refresh = true }: { notify?: boolean; refresh?: boolean } = {}) {
  const { partner } = useSpotPartner();
  const apiUrl = useSpotApiUrl();
  const queryClient = useQueryClient();
  const { address } = useConnection();
  const previous = useRef<{ key: string; orders: Order[]; startedAt: number } | undefined>(
    undefined,
  );
  const key = `${apiUrl}:${partner}:${address}`;
  useEffect(() => {
    if (!orders) return;
    // Include locally submitted snapshots even before the first history result;
    // they may have filled before indexing caught up.
    const submitted = useRecentOrder.getState().submitted.filter(order => order.maker.toLowerCase() === address?.toLowerCase()
      && (order.apiUrl ?? DEFAULT_SPOT_API_URL) === apiUrl);
    const baseline = previous.current?.key === key ? previous.current : undefined;
    const submittedKeys = new Set(submitted.map(order => `${order.chainId}:${order.historyKey}`));
    const candidates = baseline ? orders : orders.filter(order => submittedKeys.has(`${order.chainId}:${order.historyKey}`));
    if (baseline || submitted.length) {
      const changed = new Map<number, { tokens: string[]; events: string[]; hashes: string[] }>();
      for (const { order, completed, fillChanged, hashes } of getOrderFillEvents([...submitted, ...(baseline?.orders ?? [])], candidates, baseline?.startedAt ?? Date.now())) {
        if (notify && completed) notifyOrderFilled(order, apiUrl);
        if (fillChanged) {
          const group = changed.get(order.chainId) ?? { tokens: [], events: [], hashes: [] };
          group.tokens.push(order.srcTokenAddress, order.dstTokenAddress);
          group.events.push(`${order.id}:${order.srcAmountFilled}:${order.dstAmountFilled}`);
          group.hashes.push(...hashes);
          changed.set(order.chainId, group);
        }
      }
      // One poll can update several orders; refresh the shared balance query once.
      if (refresh && address) for (const [network, group] of changed) {
        void refreshBalancesAfterFill(queryClient, network, address, group.tokens, [], group.events.sort().join(","), group.hashes);
      }
    }
    previous.current = { key, orders, startedAt: baseline?.startedAt ?? Date.now() };
  }, [orders, queryClient, address, key, apiUrl, notify, refresh]);
}

interface CancellationInput {
  order?: HistoryOrder;
  address?: string;
  partner: Partners;
  apiUrl: string;
  wallet: SpotWalletPort;
  toastId: string;
}

function cancellationPreviews(order: Pick<Order, "chainId" | "historyKey" | "maker"> | undefined, apiUrl: string) {
  if (!order) return [];
  return Object.values(useSubmissionPreview.getState().entries).filter(entry =>
    (entry.apiUrl ?? DEFAULT_SPOT_API_URL) === apiUrl && entry.order?.chainId === order.chainId && entry.order.historyKey === order.historyKey &&
    entry.order.maker.toLowerCase() === order.maker.toLowerCase());
}

function cancellationNotification(title: string, preview: SubmissionPreview | undefined, chainId?: number, message?: string) {
  return {
    title,
    description: createElement(TradeToastDetails, {
      input: preview?.input,
      output: preview?.output,
      chainId,
      message,
      transactions: preview?.transactions,
    }),
  };
}

export function useCancelOrder(order?: HistoryOrder, partnerOverride?: Partners, apiUrlOverride?: string) {
  const { partner: selectedPartner } = useSpotPartner();
  const partner = partnerOverride ?? selectedPartner;
  const selectedApiUrl = useSpotApiUrl();
  const apiUrl = apiUrlOverride ?? order?.apiUrl ?? selectedApiUrl;
  const wallet = useWalletInteractions();
  const { address } = useConnection();
  const queryClient = useQueryClient();
  const isOrderCancelling = useOrderCancelling(order, partner, apiUrl);
  const toastId = `${CANCEL_ORDER_TOAST_ID}:${apiUrl}:${partner}:${order?.chainId}:${order?.maker.toLowerCase()}:${order?.historyKey}`;
  const [confirmed, setConfirmed] = useState<{ toastId: string; hash: `0x${string}` }>();
  // Cancellation is a wallet write: start it only from an explicit user action.
  const mutation = useMutation({
    mutationKey: spotKeys.cancellation(partner, order?.chainId, order?.maker, order?.historyKey, apiUrl),
    mutationFn: async ({ order, address, partner, apiUrl, wallet, toastId }: CancellationInput) => {
      if (isMockOrder(order)) throw new Error("Sample orders are read-only");
      if (!order || !address)
        throw new Error("Connect the order's wallet and network to cancel");
      // Keep the submission's scope if the selector or wallet changes while the
      // client loads, the wallet confirms, or history catches up.
      const scope = { partner, apiUrl, chainId: order.chainId, account: address, historyKey: order.historyKey, toastId };
      const client = await queryClient.fetchQuery(spotClientQueryOptions(scope.partner, scope.chainId, true, scope.apiUrl));
      const cached = queryClient.getQueryData<Order[]>(spotKeys.orders(scope.partner, "all", scope.account, scope.apiUrl));
      const latest = cached?.find(item => item.chainId === scope.chainId && item.historyKey === scope.historyKey) ?? order;
      const hash = await cancelSdkOrder(client, wallet, latest, scope.account);
      // Retain receipt links with the captured submission details even after
      // its form closes, so later notifications include confirmed transactions.
      for (const preview of cancellationPreviews(latest, scope.apiUrl)) {
        useSubmissionPreview.getState().upsert({
          ...preview,
          transactions: [{ label: "Cancellation transaction", hash }],
        });
      }
      setConfirmed({ toastId: scope.toastId, hash });
      return {
        ...scope,
        hash,
      };
    },
    retry: false,
    onMutate: ({ toastId, order, apiUrl }) => {
      setConfirmed(undefined);
      const loadingToast = createLoadingToast(toastId);
      const notification = cancellationNotification("Cancelling order…", cancellationPreviews(order, apiUrl)[0], order?.chainId);
      loadingToast.show(notification.title, { description: notification.description });
      return { toastId, loadingToast };
    },
    onSuccess: async (result, _variables, context) => {
      const preview = cancellationPreviews({ chainId: result.chainId, historyKey: result.historyKey, maker: result.account }, result.apiUrl)[0];
      const details = cancellationNotification("Confirming order cancellation…", preview, result.chainId);
      const notification = {
        id: result.toastId,
        description: preview ? details.description : createElement(TradeToastDetails, {
          chainId: result.chainId,
          transactions: [{ label: "Cancellation transaction", hash: result.hash }],
        }),
      };
      const loadingToast = context?.loadingToast ?? createLoadingToast(result.toastId);
      loadingToast.show(details.title, { description: notification.description });
      const refresh = watchCancelledOrder(queryClient, result);
      void refreshTokenBalances(queryClient, result.chainId, result.account, [zeroAddress,
        _variables.order?.srcTokenAddress, _variables.order?.dstTokenAddress,
      ]).catch(() => { /* A balance refresh cannot undo a confirmed cancellation. */ });
      const status = await refresh.finished;
      if (status === OrderStatus.Cancelled) {
        toast.success("Order cancelled", notification);
      } else if (status === OrderStatus.Completed) {
        toast.info("Order already filled", notification);
      } else if (status === OrderStatus.Expired) {
        toast.info("Order expired", notification);
      } else {
        toast.dismiss(result.toastId);
      }
    },
    onError: (error, variables, context) => {
      const id = context?.toastId;
      if (isUserRejectedError(error)) {
        dismissTransactionRejectedToast({ id });
      } else {
        const preview = cancellationPreviews(variables.order, variables.apiUrl)[0];
        const notification = cancellationNotification("Cancel failed", preview, variables.order?.chainId, error.message);
        toast.error(notification.title, {
          id,
          description: preview ? notification.description : error.message,
        });
      }
    },
  });
  return {
    cancelOrder: (_variables?: void, options?: Parameters<typeof mutation.mutate>[1]) =>
      mutation.mutate({ order, address, partner, apiUrl, wallet, toastId }, options),
    isLoading: mutation.isPending || isOrderCancelling,
    isSuccess: mutation.isSuccess,
    transactionHash: confirmed?.toastId === toastId ? confirmed.hash : undefined,
  };
}

export function useHistoryOrder(
  order?: Order,
  inputToken?: Token,
  outputToken?: Token,
) {
  return useMemo(
    () =>
      order
        ? describeOrder(
            order,
            inputToken,
            outputToken,
          )
        : undefined,
    [order, inputToken, outputToken],
  );
}
