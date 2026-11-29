"use client";

import { useHistoryOrdersQuery } from "@/lib/hooks/use-history-orders-query";
import { useHistoryNotifications } from "@/components/advanced-order/use-order-client";
/** Observe the shared wallet-wide order query even when history is closed. */
export function OrderFillMonitor() {
  const { data } = useHistoryOrdersQuery();
  useHistoryNotifications(data);
  return null;
}
