"use client";

import { useCurrenciesQuery } from "@/lib/hooks/use-currencies-query";
import { TradeToastDetails, type ToastAsset, type ToastTransaction } from "./trade-toast-details";

/** Reuse the token catalog for artwork; unknown tokens retain address-based fallbacks. */
export function OrderFillToastDetails({ input, output, chainId, transactions }: {
  input: ToastAsset;
  output: ToastAsset;
  chainId: number;
  transactions: ToastTransaction[];
}) {
  const { data: currencies } = useCurrenciesQuery(chainId);
  const withLogo = (asset: ToastAsset): ToastAsset => {
    const address = asset.token.address?.toLowerCase();
    const known = address ? currencies?.find(currency => currency.address.toLowerCase() === address) : undefined;
    return { ...asset, token: { ...asset.token, logoUrl: asset.token.logoUrl || known?.logoUrl, logoFallbackUrls: asset.token.logoFallbackUrls ?? known?.logoFallbackUrls, name: asset.token.name || known?.name } };
  };
  return <TradeToastDetails input={withLogo(input)} output={withLogo(output)} chainId={chainId} transactions={transactions} />;
}
