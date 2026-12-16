"use client";

import { useEffect, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { OrderStatus, type Order } from "@orbs-network/spot-ui";
import { useConnection } from "wagmi";
import { spotClientQueryOptions, invalidateOrderQueries } from "@/lib/spot/queries";
import { useRecentOrder } from "@/lib/spot/recent-order";
import {
  dismissPendingSubmission, findPendingOrder, getPendingSubmissions, getServerPendingSubmissions,
  isSubmittingPendingOrder, refreshPendingSubmissions, subscribePendingSubmissions,
  type PendingSubmission,
} from "@/lib/spot/submission-recovery";
import { getFillTransactionHash, useSwapActivity } from "@/lib/swap/activity";
import { toAmountUI } from "@/lib/spot/token-utils";

function restoreOrder(entry: PendingSubmission, order: Order) {
  useRecentOrder.getState().add({ ...order, partner: entry.partner, apiUrl: entry.apiUrl });
  if (entry.kind !== "swap") return;
  const status = order.status === OrderStatus.Completed ? "confirmed"
    : order.status === OrderStatus.Cancelled ? "cancelled"
    : order.status === OrderStatus.Expired ? "expired" : "pending";
  const inputToken = entry.tokens?.input;
  const outputToken = entry.tokens?.output;
  useSwapActivity.getState().add({
    kind: "spot", account: entry.account, chainId: entry.chainId, apiUrl: entry.apiUrl, partner: entry.partner,
    order, orderId: order.id, txHash: getFillTransactionHash(order), status, createdAt: order.createdAt,
    inputToken, outputToken, inputSymbol: inputToken?.symbol || "Input", outputSymbol: outputToken?.symbol || "Output",
    inputAmount: toAmountUI(order.srcAmount, inputToken?.decimals),
    outputAmount: toAmountUI(order.dstAmountFilled, outputToken?.decimals) || undefined,
  });
}

function PendingOrder({ entry }: { entry: PendingSubmission }) {
  const queryClient = useQueryClient();
  const sending = useSyncExternalStore(subscribePendingSubmissions, () => isSubmittingPendingOrder(entry), () => false);

  useEffect(() => {
    if (sending) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function check() {
      try {
        const client = await queryClient.fetchQuery(spotClientQueryOptions(entry.partner, entry.chainId, true, entry.apiUrl));
        const order = await findPendingOrder(entry, client);
        if (!active) return;
        if (order) {
          restoreOrder(entry, order);
          dismissPendingSubmission(entry);
          void invalidateOrderQueries(queryClient, entry);
          return;
        }
        if (Date.now() > entry.deadline) {
          dismissPendingSubmission(entry);
          return;
        }
      } catch {
        // Retry history reads without resubmitting the signed order.
      }
      if (active) timer = setTimeout(check, 30_000);
    }
    void check();
    return () => { active = false; clearTimeout(timer); };
  }, [entry, queryClient, sending]);
  return null;
}

export function OrderSubmissionRecovery() {
  const { address } = useConnection();
  const entries = useSyncExternalStore(subscribePendingSubmissions, getPendingSubmissions, getServerPendingSubmissions);
  useEffect(refreshPendingSubmissions, []);
  return entries.filter(entry => entry.account === address?.toLowerCase()).map(entry =>
    <PendingOrder key={JSON.stringify([entry.account, entry.chainId, entry.partner, entry.apiUrl, entry.fingerprint])} entry={entry} />
  );
}
