"use client";

import { useEffect } from "react";
import { Partners } from "@orbs-network/spot-ui";
import { toast } from "sonner";
import { useSpotPartner } from "./use-spot-partner";
import { useSpotSwapClient } from "./use-spot-swap-client";

export function usePartnerRegistrationToast(quoteError: Error | null) {
  const { partner } = useSpotPartner();
  const isCustomPartner = partner.toLowerCase() !== Partners.External;
  // Observe the quote client without starting a configuration request for the toast.
  const { data: client, error: configError } = useSpotSwapClient(false);
  // The config endpoint can return the External template for an unregistered ID.
  const usesExternalFallback = isCustomPartner && client?.rePermitData.partner?.toLowerCase() === Partners.External;
  const unknownPartner = usesExternalFallback || [configError, quoteError].some(error =>
    error && /\bunknown exchange key\b/i.test(error.message),
  );

  useEffect(() => {
    if (!unknownPartner) return;
    const id = toast.warning(`Spot hasn’t enabled ${partner} on this network yet.`, {
      id: "spot-partner-registration",
      duration: Infinity,
      description: "Check the partner ID or ask the Orbs team to activate it.",
    });
    return () => { toast.dismiss(id); };
  }, [partner, unknownPartner]);
}
