"use client";
import { trackFunnel } from "@/lib/funnel-analytics";
import { useDeveloperMode } from "@/lib/hooks/use-developer-mode";
import { LiveOrderFlowTrigger } from "@developer-tools";
import { SubmitSwapButton } from "@/components/submit-swap-button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useActionHandlers } from "@/lib/hooks/use-action-handlers";
import { useOrderSubmitFlowStore } from "@/lib/hooks/store";
import { useTranslations } from "@/lib/use-translations";
import { OrderType, type Order } from "@orbs-network/spot-ui";
import { ExecutionPhase } from "@/lib/spot/execution";
import { getOrderSubmissionView, useOrderExecution, type OrderExecution } from "./use-order-execution";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useConnection } from "wagmi";
import { getOrderTitle } from "./utils";
import { SubmitOrderPanel } from "./review-panel";
import { useOrderForm } from "./use-order-form";
import { OrderReviewSnapshotContext, useOrderReview } from "./use-order-review";
import { OrderDetailsModal } from "@/features/order-history/details-modal";

export function SubmitOrder() {
  const { orderType: strategy } = useOrderForm();
  const { isDeveloperPlayground } = useDeveloperMode();
  const t = useTranslations();
  const execution = useOrderExecution();
  const [previewOrder, setPreviewOrder] = useState<Order>();
  const { phase, view, isSubmitting, submitDisabled, reviewDisabled, quoteLoading, returnToReview, detachSubmission } = execution;
  const isFetchingQuote = quoteLoading && !isSubmitting;
  const { setInputAmount } = useActionHandlers();
  const { chainId, address } = useConnection();
  const open = useOrderSubmitFlowStore(state => state.isReviewOpen);
  const setOpen = useOrderSubmitFlowStore(state => state.setReviewOpen);
  useEffect(() => {
    if (isDeveloperPlayground) setOpen(false);
    return () => {
      setOpen(false);
      detachSubmission();
    };
  }, [isDeveloperPlayground, setOpen, detachSubmission]);
  const orderTitle = getOrderTitle(strategy, t);
  const order = useOrderReview();
  const orderType = order.form.orderType === OrderType.LIMIT
    ? orderTitle
    : `${orderTitle} ${order.form.values.isMarketOrder ? "Market" : "Limit"}`;
  const currentReview = useRef({ execution, order, orderType });
  useLayoutEffect(() => { currentReview.current = { execution, order, orderType }; }, [execution, order, orderType]);
  const [closingSnapshot, setClosingSnapshot] = useState<{
    execution: OrderExecution; order: ReturnType<typeof useOrderReview>; orderType: string;
  } | null>(null);
  const outgoing = open ? null : closingSnapshot;

  useEffect(() => {
    if (phase === ExecutionPhase.REJECTED) returnToReview();
  }, [phase, returnToReview]);

  function openReview() {
    trackFunnel({ name: "review_opened", product: "advanced" });
    if (!isSubmitting) returnToReview();
    setClosingSnapshot(null);
    setOpen(true);
  }

  function freezeReview() {
    const snapshot = useOrderSubmitFlowStore.getState().execution;
    setClosingSnapshot({
      ...currentReview.current,
      execution: { ...currentReview.current.execution, ...snapshot, view: getOrderSubmissionView(snapshot) },
    });
  }

  function closeReview() {
    if (!useOrderSubmitFlowStore.getState().isReviewOpen) return;
    freezeReview();
    setOpen(false);
    if (isSubmitting || view === "success") {
      detachSubmission();
      setInputAmount("");
    } else {
      returnToReview();
    }
  }

  function viewOrder() {
    if (!execution.order) return;
    // Retain the created order independently of the submission flow's reset.
    setPreviewOrder(execution.order);
    closeReview();
  }

  function closeAfterSubmission() {
    if (!useOrderSubmitFlowStore.getState().isReviewOpen) return;
    freezeReview();
    setOpen(false);
    detachSubmission();
    setInputAmount("");
  }

  if (isDeveloperPlayground) {
    return (
      <div className="flex w-full items-center gap-2">
        <LiveOrderFlowTrigger mode="live" submitDisabled={submitDisabled || quoteLoading} />
        <LiveOrderFlowTrigger mode="demo" />
      </div>
    );
  }

  return (
    <div className="flex w-full items-center gap-2">
      <div className="min-w-0 flex-1">
        <Dialog
          open={open}
          onOpenChange={(nextOpen) => (nextOpen ? openReview() : closeReview())}
        >
          <SubmitSwapButton
            onClick={openReview}
            disabled={reviewDisabled}
            isLoading={isFetchingQuote}
            text={isFetchingQuote ? t("fetchingQuote") : "Review"}
            validateSwap={false}
            chainId={chainId}
          />
          <DialogContent
            data-trade-review
            data-order-submit-review
            presentation="center"
            onCloseAutoFocus={event => { if (previewOrder) event.preventDefault(); }}
            className="flex flex-col w-[calc(100vw-1rem)] overflow-hidden sm:max-w-[460px]"
          >
            <OrderReviewSnapshotContext.Provider value={outgoing?.order ?? null}>
              <DialogHeader><DialogTitle>{(outgoing?.execution.view ?? view) === "success" ? "Order placed" : outgoing?.orderType ?? orderType}</DialogTitle></DialogHeader>
              <div data-review-scroll className="min-h-0 min-w-0 overflow-x-hidden overflow-y-auto overscroll-contain">
                <SubmitOrderPanel execution={outgoing?.execution ?? execution} onClose={closeReview} onViewOrder={viewOrder} onSubmitted={closeAfterSubmission} />
              </div>
            </OrderReviewSnapshotContext.Provider>
          </DialogContent>
        </Dialog>
        <OrderDetailsModal
          orderId={previewOrder?.historyKey}
          order={previewOrder}
          chainId={previewOrder?.chainId ?? chainId ?? 0}
          hasWallet={Boolean(address)}
          loading={false}
          error={null}
          onClose={() => setPreviewOrder(undefined)}
          onCloseAutoFocus={event => {
            event.preventDefault();
            document.querySelector<HTMLInputElement>('[data-advanced-order-content] [name="source-amount"]')?.focus({ preventScroll: true });
          }}
        />
      </div>
    </div>
  );
}
