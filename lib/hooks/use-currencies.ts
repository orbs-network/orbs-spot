import { useMemo } from "react";
import { filterCurrencies, getTokenKey, isNativeAddress, sortTokens } from "../utils";
import { erc20Abi, getAddress, isAddress } from "viem";
import { useConnection, useReadContracts } from "wagmi";
import { useBalances } from "./use-balances";
import type { Currency } from "../types";
import { MAX_DEFAULT_TOKENS, prioritizeSelectorTokens } from "../token-list";
import { useCurrenciesQuery } from "./use-currencies-query";
import { useDataChainId } from "./use-data-chain-id";

const useExternalCurrency = (address?: `0x${string}`, requestedChainId?: number) => {
  const connectedChainId = useDataChainId();
  const chainId = requestedChainId ?? connectedChainId;
  const enabled = Boolean(address && chainId);
  const { data: externalCurrency, isPending } = useReadContracts({
    allowFailure: false,
    contracts: [
      {
        address,
        chainId,
        abi: erc20Abi,
        functionName: "decimals",
      },
      {
        address,
        chainId,
        abi: erc20Abi,
        functionName: "name",
      },
      {
        address,
        chainId,
        abi: erc20Abi,
        functionName: "symbol",
      },
    ],
    query: {
      enabled,
      staleTime: 24 * 60 * 60_000,
      gcTime: 30 * 60_000,
    },
  });

  const currency = useMemo((): Currency | undefined => {
    if (!address || !externalCurrency) return undefined;
    return {
      chainId,
      decimals: externalCurrency[0] ?? 0,
      name: externalCurrency[1] ?? "",
      symbol: externalCurrency[2] ?? "",
      address: getAddress(address),
      logoUrl: "",
      imported: true,
    };
  }, [externalCurrency, address, chainId]);
  return { currency, isLoading: enabled && isPending };
};

const useAllCurrencies = () => {
  const { chainId } = useConnection();
  const {
    data: currencies,
    isError,
    isLoading,
    refetch,
  } = useCurrenciesQuery();

  const { data: balances } = useBalances();

  const hasTokenBalance = useMemo(() => {
    if (!currencies?.length || !balances) return false;

    return currencies.some((currency) => {
      const raw = balances[getTokenKey(currency.address)]?.toString();
      return raw !== undefined && raw !== "" && raw !== "0";
    });
  }, [currencies, balances]);

  const result = useMemo(() => {
    if (!currencies) return [];
    if (!balances || !hasTokenBalance) return currencies;

    return sortTokens(currencies, balances, chainId);
  }, [currencies, balances, chainId, hasTokenBalance]);

  return {
    balances,
    currencies: result,
    isError,
    isLoading,
    refetch,
  };
};

// Polygon exposes the same native POL balance through this system contract.
const polygonNativeAlias = "0x0000000000000000000000000000000000001010";

export const useCurrencies = (query?: string) => {
  const search = query?.trim() ?? "";
  const polygon = useDataChainId() === 137;
  const searchingNativeAlias = polygon && search.toLowerCase() === polygonNativeAlias;
  const { balances, currencies, isError, isLoading, refetch } =
    useAllCurrencies();
  const internalCurrencies = useMemo(() => {
    if (searchingNativeAlias) return currencies.filter(currency => isNativeAddress(currency.address));
    const selectable = polygon ? currencies.filter(currency => currency.address.toLowerCase() !== polygonNativeAlias) : currencies;
    const prioritized = prioritizeSelectorTokens(selectable, balances);
    return search ? filterCurrencies(prioritized, [search]) : prioritized;
  }, [balances, currencies, polygon, search, searchingNativeAlias]);

  const allowExternal =
    search && !searchingNativeAlias && !isLoading && !internalCurrencies?.length && isAddress(search);

  const { currency: externalCurrency, isLoading: isLoadingExternal } = useExternalCurrency(
    allowExternal ? search as `0x${string}` : undefined
  );

  const result = useMemo(
    () => externalCurrency ? [externalCurrency] : internalCurrencies.slice(0, MAX_DEFAULT_TOKENS),
    [externalCurrency, internalCurrencies],
  );

  return {
    balances,
    currencies: result,
    isError,
    isLoading: isLoading || isLoadingExternal,
    refetch,
  };
};

export const useCurrencyMetadata = (address?: string, chainId?: number) => {
  const tokenKey = getTokenKey(address);
  const { data: currencies, isLoading } = useCurrenciesQuery(chainId);

  const internalCurrency = useMemo(() => {
    return currencies?.find((currency) => getTokenKey(currency.address) === tokenKey);
  }, [currencies, tokenKey]);

  const allowExternal =
    address &&
    !internalCurrency &&
    !isLoading &&
    !isNativeAddress(address) &&
    isAddress(address);

  const externalCurrency = useExternalCurrency(
    allowExternal ? address : undefined, chainId
  );

  const currency = internalCurrency ?? externalCurrency.currency;
  return { currency, isLoading: !currency && (isLoading || externalCurrency.isLoading) };
};

export const useCurrency = (address?: string, chainId?: number) =>
  useCurrencyMetadata(address, chainId).currency;
