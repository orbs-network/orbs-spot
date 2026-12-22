"use client";

import { useEffect } from "react";
import { toast } from "sonner";
import { useSpotPartner } from "@/lib/hooks/use-spot-partner";
import { getSpotPlatform } from "@/lib/partners/spot";

export function SpotApprovalToast() {
  const { partner } = useSpotPartner();
  const dexId = getSpotPlatform(partner);

  useEffect(() => {
    if (!dexId) return;
    const controller = new AbortController();
    const url = new URL("https://launch.orbs.network/api/spot-approval");
    url.searchParams.set("dexId", dexId);
    let toastId: string | number | undefined;

    async function checkApproval() {
      try {
        const response = await fetch(url, { signal: controller.signal });
        if (!response.ok) return;
        const status = await response.json();
        if (!controller.signal.aborted && status?.approved === false) {
          toastId = toast.info("Approval pending", { id: "spot-setup-approval" });
        }
      } catch {
        // An unavailable status cannot confirm that approval is pending.
      }
    }

    void checkApproval();
    return () => {
      controller.abort();
      if (toastId !== undefined) toast.dismiss(toastId);
    };
  }, [dexId]);

  return null;
}
