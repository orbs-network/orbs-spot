"use client";

import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { useQueryClient } from "@tanstack/react-query";
import { OrderStatus, type Order } from "@orbs-network/spot-ui";
import { useConnection } from "wagmi";
import { Button } from "@/components/ui/button";
import { spotClientQueryOptions, invalidateOrderQueries } from "@/lib/spot/queries";
import { getOrderHref } from "@/lib/spot/order-link";
import { useRecentOrder } from "@/lib/spot/recent-order";
import {
  dismissPendingSubmission, findPendingOrder, getPendingSubmissions, getServerPendingSubmissions,
  isSubmittingPendingOrder, refreshPendingSubmissions, subscribePendingSubmissions,
  type PendingSubmission, type SubmissionKind,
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

function PendingOrder({ entry, autoCheck, onRecovered }: { entry: PendingSubmission; autoCheck: boolean; onRecovered?: (order: Order) => void }) {
  const queryClient = useQueryClient();
  const { address } = useConnection();
  const [busy, setBusy] = useState(false);
  const checkedOnMount = useRef(false);
  const requestInFlight = useRef(false);
  const [message, setMessage] = useState("");
  const [canDismiss, setCanDismiss] = useState(false);
  const [confirmDismiss, setConfirmDismiss] = useState(false);
  const sending = useSyncExternalStore(subscribePendingSubmissions, () => isSubmittingPendingOrder(entry), () => false);
  const check = async () => {
    if (requestInFlight.current || isSubmittingPendingOrder(entry) || address?.toLowerCase() !== entry.account) return;
    requestInFlight.current = true;
    setBusy(true);
    setCanDismiss(false);
    setConfirmDismiss(false);
    setMessage("Checking the original order history…");
    try {
      const client = await queryClient.fetchQuery(spotClientQueryOptions(entry.partner, entry.chainId, true, entry.apiUrl));
      const order = await findPendingOrder(entry, client);
      if (!order) {
        setMessage("The order isn’t visible in history yet. That doesn’t mean it failed.");
        setCanDismiss(Date.now() > entry.deadline);
        return;
      }
      restoreOrder(entry, order);
      dismissPendingSubmission(entry);
      void invalidateOrderQueries(queryClient, entry);
      onRecovered?.(order);
    } catch {
      setMessage("Couldn’t verify the original order. Try checking again.");
    } finally {
      requestInFlight.current = false;
      setBusy(false);
    }
  };

  const checkOnMount = useEffectEvent(() => check());
  useEffect(() => {
    if (!autoCheck || sending || checkedOnMount.current || address?.toLowerCase() !== entry.account) return;
    checkedOnMount.current = true;
    void checkOnMount();
  }, [autoCheck, sending, address, entry.account]);

  return <div className="flex flex-col gap-2 rounded-lg border border-border p-3 text-sm" data-order-recovery>
    <p className="font-medium">{sending ? "Waiting for submission confirmation" : "Submission unconfirmed"}</p>
    <p className="text-muted-foreground" role="status">{message || "This order may already have been accepted. Check its status before submitting again."}</p>
    <div className="flex flex-wrap items-center gap-2">
      <Button size="sm" variant="outline" disabled={busy || sending || address?.toLowerCase() !== entry.account} onClick={() => void check()}>Check status</Button>
      {canDismiss && !confirmDismiss && <Button size="sm" variant="ghost" onClick={() => setConfirmDismiss(true)}>Stop tracking…</Button>}
    </div>
    {confirmDismiss && <>
      <p className="text-muted-foreground">This order may have filled before it expired. Stopping tracking won’t cancel it or prove it failed. Check Orders before placing another.</p>
      <Button size="sm" variant="outline" disabled={busy || sending} onClick={() => {
        try { dismissPendingSubmission(entry); } catch { setMessage("Couldn’t update recovery storage. Try again."); }
      }}>Stop tracking this attempt</Button>
    </>}
  </div>;
}

export function OrderSubmissionRecovery({ kind, onRecovered }: { kind?: SubmissionKind; onRecovered?: () => void }) {
  const { address } = useConnection();
  const [orderLink, setOrderLink] = useState<{ account: string; href: string }>();
  const entries = useSyncExternalStore(subscribePendingSubmissions, getPendingSubmissions, getServerPendingSubmissions);
  useEffect(refreshPendingSubmissions, []);
  const account = address?.toLowerCase();
  const visible = entries.filter(entry => entry.account === account && (!kind || entry.kind === kind));
  return <>
    {visible.map(entry => <PendingOrder key={JSON.stringify([entry.chainId, entry.partner, entry.apiUrl, entry.fingerprint])}
      entry={entry} autoCheck={!kind} onRecovered={order => {
        setOrderLink({ account: entry.account, href: getOrderHref(order, entry.apiUrl) });
        onRecovered?.();
      }} />)}
    {orderLink && account === orderLink.account && <p className="text-sm" role="status">Order found. <Link className="underline" href={orderLink.href}>View order</Link></p>}
  </>;
}
