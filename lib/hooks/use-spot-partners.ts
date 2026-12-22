"use client";

import { useQuery } from "@tanstack/react-query";
import { fetchSpotConfig } from "@orbs-network/spot-ui/internal";
import { parseSpotPartners } from "@/lib/spot/partners";

export function useSpotPartners(enabled = true) {
  return useQuery({
    queryKey: ["spot", "partners"],
    // Share the SDK’s in-flight request and five-minute cache with createClient.
    queryFn: fetchSpotConfig,
    select: parseSpotPartners,
    staleTime: 5 * 60_000,
    retry: 2,
    enabled,
  });
}
