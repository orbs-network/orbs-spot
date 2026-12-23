"use client";

import { useCallback } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { Partners } from "@orbs-network/spot-ui";
import { getActiveSpotPartner, getConfiguredSpotPlatform, getSpotPlatform } from "@/lib/partners/spot";
import { parseSpotPartner } from "@/lib/spot/partners";
import { updateUrlSearchParams } from "@/lib/url-state";
import { isSpotDebugMode } from "@/lib/spot/api";

export function useSpotPartner() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const isDebugMode = isSpotDebugMode(searchParams);
  const defaultPartner = getActiveSpotPartner();
  const canEditPlatform = isDebugMode && searchParams.get("debug") === "true";
  const canSelectPartner = canEditPlatform || (isDebugMode && !getConfiguredSpotPlatform());
  const partner = canSelectPartner
    ? parseSpotPartner(searchParams.get("partner"), defaultPartner)
    : defaultPartner;
  const setPartner = useCallback((value: Partners) => {
    if (!canSelectPartner) return;
    updateUrlSearchParams(pathname, searchParams, params => {
      params.set("partner", value);
      if (value !== Partners.Launch) params.delete("platformId");
    });
  }, [canSelectPartner, pathname, searchParams]);

  const setPlatform = useCallback((id: string) => {
    if (!canEditPlatform || partner !== Partners.Launch) return;
    updateUrlSearchParams(pathname, searchParams, params => {
      if (id) params.set("platformId", id);
      else params.delete("platformId");
    });
  }, [canEditPlatform, partner, pathname, searchParams]);

  return { partner, setPartner, isDebugMode, canSelectPartner, canEditPlatform, platform: getSpotPlatform(partner), setPlatform };
}
