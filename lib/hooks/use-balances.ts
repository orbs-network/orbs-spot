import { useQuery } from "@tanstack/react-query";
import { useConnection } from "wagmi";
import { useMemo } from "react";
import { useToAmountUI } from "./common";
import { formatBalanceAmount } from "../token-display";
import type { Currency } from "../types";
import {
  getDefaultTokensForChain,
  getPopularTokenForChain,
  getTokenKey,
  uniqueTokenAddresses,
} from "../utils";
import { useSwapParams } from "./use-swap-params";
import { useUserStore } from "./store";
import { DEFAULT_CHAIN_ID } from "../consts";
import { zeroAddress } from "viem";
import { useDataChainId } from "./use-data-chain-id";
import { useCurrenciesQuery } from "./use-currencies-query";
import { fetchBalances, type BalanceResponse } from "../balance-client";
import { MAX_DEFAULT_TOKENS } from "../token-list";

const FULL_BALANCE_REFRESH_MS = 120_000;

const useWatchedBalanceAddresses = () => {
  const { chainId } = useConnection();
  const dataChainId = useDataChainId();
  const tokenChainId = chainId ?? dataChainId ?? DEFAULT_CHAIN_ID;
  const { data: currencies } = useCurrenciesQuery(tokenChainId);
  const { inputCurrency, outputCurrency } = useSwapParams();
  const customCurrencies = useUserStore((state) => state.customCurrencies);

  return useMemo(() => {
    const custom =
      customCurrencies[tokenChainId]?.map((currency) => currency.address) ?? [];
    const defaultTokens = getDefaultTokensForChain(tokenChainId);

    return uniqueTokenAddresses([
      zeroAddress,
      defaultTokens.input,
      defaultTokens.output,
      inputCurrency,
      outputCurrency,
      ...getPopularTokenForChain(tokenChainId),
      ...(currencies?.slice(0, MAX_DEFAULT_TOKENS).map(currency => currency.address) ?? []),
      ...custom,
    ]).sort();
  }, [currencies, customCurrencies, inputCurrency, outputCurrency, tokenChainId]);
};

const useBalanceQueryMeta = () => {
  const { chainId, address } = useConnection();
  const watchedAddresses = useWatchedBalanceAddresses();
  const watchedAddressesKey = watchedAddresses.join(",");

  const queryKey = useMemo(
    () => ["balances", chainId, address?.toLowerCase(), watchedAddressesKey],
    [chainId, address, watchedAddressesKey],
  );

  return useMemo(
    () => ({ address, chainId, queryKey, watchedAddresses }),
    [address, chainId, queryKey, watchedAddresses],
  );
};

// Balance reads and post-transaction refreshes use this same query. Calling
// refetch updates every subscribed balance display without a second mutation cache.
export const useBalances = () => {
  const { chainId, address, queryKey, watchedAddresses } =
    useBalanceQueryMeta();

  return useQuery<BalanceResponse>({
    queryKey,
    queryFn: ({ signal }) =>
      fetchBalances({ chainId, address, tokens: watchedAddresses, signal }),
    enabled: !!chainId && !!address && watchedAddresses.length > 0,
    // Targeted cache updates preserve dataUpdatedAt, so they do not postpone
    // the periodic refresh of unrelated assets.
    refetchInterval: query => query.state.status === "success" && query.state.fetchStatus === "idle" && query.state.dataUpdatedAt
      ? Math.max(1_000, FULL_BALANCE_REFRESH_MS - (Date.now() - query.state.dataUpdatedAt))
      : FULL_BALANCE_REFRESH_MS,
    refetchIntervalInBackground: false,
    staleTime: 60_000,
    gcTime: 5 * 60_000,
  });
};

export const useBalance = (currency?: Currency) => {
  const { data: balances, isLoading, isError, refetch } = useBalances();
  const { address } = useConnection();
  const watchedAddresses = useWatchedBalanceAddresses();
  const tokenKey = getTokenKey(currency?.address);
  const isWatched = tokenKey ? watchedAddresses.includes(tokenKey) : false;

  const balance = useMemo(() => {
    return isError ? undefined : balances?.[tokenKey];
  }, [balances, isError, tokenKey]);

  const ui = useToAmountUI(currency?.decimals, balance);

  const formatted = formatBalanceAmount(ui);

  return useMemo(
    () => ({
      ui,
      wei: balance,
      formatted,
      isLoading: isWatched && isLoading,
      isUnavailable: Boolean(address) && isWatched && !isLoading && (isError || balance === undefined),
      refetch,
    }),
    [address, balance, formatted, isError, isLoading, isWatched, refetch, ui],
  );
};
