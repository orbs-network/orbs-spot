"use client";

import { useConnection } from "wagmi";
import { useQuery } from "@tanstack/react-query";
import { spotClientQueryOptions } from "@/lib/spot/queries";
import { useDataChainId } from "./use-data-chain-id";
import { useSpotPartnerChains } from "./use-spot-partner-chains";
import { useDeveloperMode } from "./use-developer-mode";
import { useSpotApiUrl } from "./use-spot-api-url";

export function useSpotSwapClient(enabled = true, requestedChainId?: number) {
  const { isConnecting, isReconnecting } = useConnection();
  const dataChainId = useDataChainId();
  const chainId = requestedChainId ?? dataChainId;
  // A disconnected preview can use the default chain once wallet restoration settles.
  const ready = requestedChainId !== undefined || (!isConnecting && !isReconnecting);
  const { partner, chains } = useSpotPartnerChains(enabled);
  const { isDeveloperPlayground } = useDeveloperMode();
  const apiUrl = useSpotApiUrl();
  return useQuery({
    ...spotClientQueryOptions(partner, chainId, isDeveloperPlayground, apiUrl),
    enabled: enabled && ready && chains.some(chain => chain.id === chainId),
  });
}
