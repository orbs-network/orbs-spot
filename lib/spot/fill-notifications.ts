import { toast } from "sonner";
import type { Order } from "@orbs-network/spot-ui";
import { createElement } from "react";
import { OrderFillToastDetails } from "@/components/ui/order-fill-toast-details";
import styles from "@/components/ui/order-fill-toast.module.css";
import { makeEllipsisAddress } from "@/lib/utils";
import { trackFunnel } from "@/lib/funnel-analytics";

type TokenInfo = { symbol?: string; name?: string; logoUrl?: string };
type OrderWithTokens = Order & { inputToken?: TokenInfo; outputToken?: TokenInfo };

// Both the submit flow and the history poll can observe the same immediate fill.
const notified = new Set<string>();

export function notifyOrderFilled(order: OrderWithTokens, apiUrl: string, tokens?: { input?: TokenInfo; output?: TokenInfo }): void {
  const id = `order-filled:${apiUrl}:${order.chainId}:${order.maker.toLowerCase()}:${order.historyKey}`;
  if (notified.has(id)) return;
  notified.add(id);
  if (notified.size > 1000) notified.delete(notified.values().next().value!);
  trackFunnel({ name: "order_filled", product: "advanced" });
  const input = tokens?.input ?? order.inputToken;
  const output = tokens?.output ?? order.outputToken;
  const hash = [...order.fills].reverse().find(fill => /^0x[\da-f]{64}$/i.test(fill.txHash))?.txHash;
  toast.success("Order filled", {
    id,
    duration: 30_000,
    closeButton: true,
    classNames: { toast: styles.toast },
    description: createElement(OrderFillToastDetails, {
      input: { token: { ...input, symbol: input?.symbol || makeEllipsisAddress(order.srcTokenAddress), address: order.srcTokenAddress, chainId: order.chainId } },
      output: { token: { ...output, symbol: output?.symbol || makeEllipsisAddress(order.dstTokenAddress), address: order.dstTokenAddress, chainId: order.chainId } },
      chainId: order.chainId,
      transactions: hash ? [{ label: "Order fill transaction", hash }] : [],
    }),
  });
}
