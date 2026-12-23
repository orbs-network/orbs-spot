import { getSpotPlatform } from "../partners/spot";
import { createClient, getOrders } from "@orbs-network/spot-ui";
import { queryOptions, replaceEqualDeep, type QueryClient } from "@tanstack/react-query";
import { getOrderTokens, orderTokensQueryOptions, withOrderTokens, type HistoryOrder } from "./order-tokens";
import { normalizeOrderStatus } from "./order-status";
import { DEFAULT_SPOT_API_URL } from "./api";

type Partner = Parameters<typeof createClient>[0];

export type OrderQueryScope = { partner: Partner; chainId: number; account: string; apiUrl?: string };

export const spotKeys = {
  cancellation: (partner: Partner, chainId?: number, account?: string, historyKey?: string, apiUrl = DEFAULT_SPOT_API_URL) =>
    ["spot-cancellation", partner, chainId, account?.toLowerCase(), historyKey, apiUrl, getSpotPlatform(partner)] as const,
  client: (partner: Partner, chainId: number, apiUrl = DEFAULT_SPOT_API_URL, disableAnalytics = false, platform = getSpotPlatform(partner)) =>
    ["spot-client", partner, chainId, apiUrl, disableAnalytics, platform] as const,
  orders: (partner: Partner, chainId: number | "all", account?: string, apiUrl = DEFAULT_SPOT_API_URL, platform = getSpotPlatform(partner)) =>
    ["spot-orders", partner, chainId, account?.toLowerCase(), apiUrl, platform] as const,
};

/** Execution clients are shared only when their service and analytics policy match. */
export function spotClientQueryOptions(partner: Partner, chainId: number, disableAnalytics = false, apiUrl = DEFAULT_SPOT_API_URL) {
  const platform = getSpotPlatform(partner);
  return queryOptions({
    queryKey: spotKeys.client(partner, chainId, apiUrl, disableAnalytics, platform),
    queryFn: () => createClient(partner, chainId, { disableAnalytics, apiUrl, platform }),
    staleTime: Infinity,
    gcTime: Infinity,
    retry: false,
    // SDK clients contain methods and are not JSON data.
    structuralSharing: false,
  });
}

/** One wallet-wide read shared by history, details, notifications and cancellation. */
export function spotOrdersQueryOptions(partner: Partner, account: string | undefined, queryClient: QueryClient, apiUrl = DEFAULT_SPOT_API_URL) {
  const platformId = getSpotPlatform(partner);
  return queryOptions({
    queryKey: spotKeys.orders(partner, "all", account, apiUrl, platformId),
    queryFn: async ({ signal }) => {
      if (!account) throw new Error("Connect a wallet to view activity");
      const orders = (await getOrders({
        swapper: account,
        exchange: partner,
        platformId,
        getv1orders: false,
        apiUrl,
        signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
      })).map(normalizeOrderStatus);
      const tokens = await queryClient.fetchQuery(orderTokensQueryOptions(queryClient, getOrderTokens(orders)));
      signal.throwIfAborted();
      // The SDK omits the partner name from its normalized order model. Keep
      // the exchange captured by this request alongside the fetched rows.
      return withOrderTokens(orders, tokens).map(order => ({ ...order, partner, apiUrl }));
    },
    enabled: Boolean(account),
    staleTime: 60_000,
    refetchInterval: 30_000,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: false,
    retry: false,
    structuralSharing: shareOrders,
  });
}

/** Preserve unchanged rows across polls, including when the server reorders them. */
export function shareOrders(previous: unknown, next: unknown): HistoryOrder[] {
  const oldOrders = previous as HistoryOrder[] | undefined;
  const byKey = new Map((oldOrders ?? []).map(order => [order.historyKey, order]));
  const orders = (next as HistoryOrder[]).map(order => replaceEqualDeep(byKey.get(order.historyKey), order));
  return oldOrders?.length === orders.length && orders.every((order, index) => order === oldOrders[index])
    ? oldOrders
    : orders;
}

/** Refresh the scope captured by the write, even if the wallet has since changed. */
export function invalidateOrderQueries(
  queryClient: QueryClient,
  { partner, account, apiUrl }: OrderQueryScope,
) {
  return Promise.allSettled([
    queryClient.invalidateQueries({ queryKey: spotKeys.orders(partner, "all", account, apiUrl) }),
  ]);
}
