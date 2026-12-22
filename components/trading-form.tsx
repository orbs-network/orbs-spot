"use client";

import Image from "next/image";
import { OrderSubmissionRecovery } from "@/components/order-submission-recovery";
import { AdvancedOrderForm } from "@/components/advanced-order-form";
import { SwapBestTradeForm } from "@/components/best-trade-form";
import { FormContainer } from "@/components/form-container";
import { useSelectedFormTab } from "@/lib/hooks/use-form-tab";
import { FormTab } from "@/lib/types";
import { DisclaimerPanel } from "@/components/advanced-order/feedback-panels";
import { useNativeConversion } from "@/lib/hooks/use-native-conversion";

function PoweredByOrbs() {
  return (
    <a
      href="https://orbs.com"
      target="_blank"
      rel="noopener noreferrer"
      className="mx-auto flex min-h-8 w-fit items-center gap-1.5 rounded-sm px-2 text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary"
    >
      Powered by
      <Image src="/orbs-logo.svg" alt="" width={16} height={16} className="size-4" />
      <span className="font-medium text-foreground">Orbs</span>
    </a>
  );
}

export function TradingForm() {
  const { selectedTab } = useSelectedFormTab();
  const isSwapTab = selectedTab.value === FormTab.SWAP;
  const nativeConversion = useNativeConversion();
  const showSwapForm = isSwapTab || Boolean(nativeConversion);

  return (
    <FormContainer footer={showSwapForm ? <PoweredByOrbs /> : <DisclaimerPanel />}>
      <OrderSubmissionRecovery />
      <div className={showSwapForm ? "block" : "hidden"}>
        <SwapBestTradeForm />
      </div>
      {/* Its draft lives in the store, so unmounting does not discard edits. */}
      {!showSwapForm && <AdvancedOrderForm />}
    </FormContainer>
  );
}
