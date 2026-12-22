"use client";

import { useCallback } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import type { Partners } from "@orbs-network/spot-ui";
import { getActiveSpotPartner, getConfiguredSpotPlatform } from "@/lib/partners/spot";
import { parseSpotPartner } from "@/lib/spot/partners";
import { updateUrlSearchParams } from "@/lib/url-state";
import { isSpotDebugMode } from "@/lib/spot/api";

export function useSpotPartner() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const isDebugMode = isSpotDebugMode(searchParams);
  const defaultPartner = getActiveSpotPartner();
  const canSelectPartner = isDebugMode && !getConfiguredSpotPlatform();
  const partner = canSelectPartner
    ? parseSpotPartner(searchParams.get("partner"), defaultPartner)
    : defaultPartner;
  const setPartner = useCallback((value: Partners) => {
    if (!canSelectPartner) return;
    updateUrlSearchParams(pathname, searchParams, params => params.set("partner", value));
  }, [canSelectPartner, pathname, searchParams]);

  return { partner, setPartner, isDebugMode, canSelectPartner };
}
