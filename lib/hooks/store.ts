import { validPercent, validSwapSlippage } from "../percent-settings";
import type { Order } from "@orbs-network/spot-ui";
import type { OrderInput } from "@/lib/spot/form";
import { ExecutionPhase, type ExecutionSnapshot } from "@/lib/spot/execution";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { type BestTradeQuote, type Currency, SwapStatus, SwapStep } from "../types";
import { DEFAULT_PRICE_PROTECTION, DEFAULT_SLIPPAGE } from "../consts";
import { getTokenKey } from "../utils";
import type { SwapAmountSide } from "../swap/quotes";

type CustomCurrencies = { [chainId: number]: Currency[] };
export type PercentSettingMode = "auto" | "custom";

type UserStore = {
  slippage: number;
  slippageMode: PercentSettingMode;
  setSlippage: (slippage: number, mode?: PercentSettingMode) => void;
  priceProtection: number;
  priceProtectionMode: PercentSettingMode;
  setPriceProtection: (
    priceProtection: number,
    mode?: PercentSettingMode,
  ) => void;
  customCurrencies: CustomCurrencies;
  setCustomCurrency: (chainId: number, currency: Currency) => void;
};

const getPersistedPercentMode = (
  value: number | undefined,
  defaultValue: number,
): PercentSettingMode => (value === undefined || value === defaultValue ? "auto" : "custom");

export const useUserStore = create<UserStore>()(
  persist(
    (set) => ({
      slippage: DEFAULT_SLIPPAGE,
      slippageMode: "auto",
      priceProtection: DEFAULT_PRICE_PROTECTION,
      priceProtectionMode: "auto",
      customCurrencies: {},
      setCustomCurrency: (chainId: number, currency: Currency) =>
        set((state) => ({
          customCurrencies: {
            ...state.customCurrencies,
            [chainId]: (state.customCurrencies[chainId] ?? [])
              .filter((it) => getTokenKey(it.address) !== getTokenKey(currency.address))
              .concat(currency),
          },
        })),
      setSlippage: (slippage, mode = "custom") =>
        set((state) => validSwapSlippage(slippage) ? { slippage, slippageMode: mode } : state),
      setPriceProtection: (priceProtection: number, mode = "custom") =>
        set((state) => validPercent(priceProtection) ? { priceProtection, priceProtectionMode: mode } : state),
    }),
    {
      name: "swap-store",
      storage: createJSONStorage(() => localStorage),
      version: 3,
      migrate: (persistedState, version) => {
        if (version >= 3) {
          return persistedState as UserStore;
        }

        const state = persistedState as Partial<UserStore>;
        // Older builds sometimes saved custom values without updating the mode.
        const wasAuto = !validSwapSlippage(state.slippage) ||
          (state.slippageMode !== "custom" && (version >= 2 || state.slippage === 0.5));

        return {
          ...state,
          slippage: wasAuto ? DEFAULT_SLIPPAGE : state.slippage,
          slippageMode: wasAuto ? "auto" : "custom",
          priceProtectionMode:
            state.priceProtectionMode ??
            getPersistedPercentMode(
              state.priceProtection,
              DEFAULT_PRICE_PROTECTION,
            ),
        };
      },
    }
  )
);

type SwapStore = {
  orderLimitPriceEnabled: boolean;
  setOrderLimitPriceEnabled: (enabled: boolean) => void;
  orderDraft: { key: string; input: OrderInput };
  setOrderInput: (key: string, input: OrderInput) => void;
  inputAmount: string;
  setInputAmount: (inputAmount: string) => void;
  outputAmount: string;
  setOutputAmount: (outputAmount: string) => void;
  amountSide: SwapAmountSide;
  pauseQuote: boolean;
  quotePauseOwner?: string;
  setPauseQuote: (pauseQuote: boolean) => void;
  pauseQuotesFor: (owner: string) => void;
  resumeQuotesFor: (owner: string) => void;
};

export const useSwapStore = create<SwapStore>((set) => ({
  orderLimitPriceEnabled: false,
  setOrderLimitPriceEnabled: (orderLimitPriceEnabled) => set({ orderLimitPriceEnabled }),
  orderDraft: { key: "", input: {} },
  setOrderInput: (key, input) => set((state) => ({
    orderDraft: {
      key,
      input: {
        ...(state.orderDraft.key === key ? state.orderDraft.input : {}),
        ...input,
      },
    },
  })),
  inputAmount: "",
  setInputAmount: (inputAmount: string) => set({ inputAmount, outputAmount: "", amountSide: "input" }),
  outputAmount: "",
  setOutputAmount: (outputAmount: string) => set({ outputAmount, inputAmount: "", amountSide: "output" }),
  amountSide: "input",
  pauseQuote: false,
  setPauseQuote: (pauseQuote: boolean) => set({ pauseQuote, quotePauseOwner: undefined }),
  pauseQuotesFor: quotePauseOwner => set({ pauseQuote: true, quotePauseOwner }),
  resumeQuotesFor: owner => set(state => state.quotePauseOwner === owner
    ? { pauseQuote: false, quotePauseOwner: undefined } : state),
}));

type FormTabStore = {
  orderHistoryOpen: boolean;
  setOrderHistoryOpen: (open: boolean) => void;
};

export const useFormTabStore = create<FormTabStore>((set) => ({
  orderHistoryOpen: false,
  setOrderHistoryOpen: (open: boolean) => set({ orderHistoryOpen: open }),
}));

type OrderSubmitFlowStore = {
  isReviewOpen: boolean;
  setReviewOpen: (open: boolean) => void;
  execution: ExecutionSnapshot;
  pendingWrappedInputAddress?: string;
  pendingWrappedContext?: { chainId: number; account: string };
  setPendingWrappedInputAddress: (address?: string, context?: { chainId: number; account: string }) => void;
};

// Wrapping finishes while the submit dialog is still rendering the original
// native-token order. Queue the form update so that changing the input token
// cannot reset or alter the in-progress order flow. Apply it when returning to
// review after failure/rejection or when closing the completed flow.
export const useOrderSubmitFlowStore = create<OrderSubmitFlowStore>((set) => ({
  isReviewOpen: false,
  setReviewOpen: (isReviewOpen) => set({ isReviewOpen }),
  execution: { phase: ExecutionPhase.IDLE },
  pendingWrappedInputAddress: undefined,
  setPendingWrappedInputAddress: (pendingWrappedInputAddress, pendingWrappedContext) =>
    set({ pendingWrappedInputAddress, pendingWrappedContext }),
}));

type BestTradeSwapStore = {
  apiUrl?: string;
  reviewedQuote?: BestTradeQuote;
  quoteReapproval?: { previousMinimum: string; currentMinimum: string };
  error?: { message: string; submissionUncertain?: boolean; retryStep?: SwapStep };
  isReviewOpen: boolean;
  setReviewOpen: (open: boolean) => void;
  isAwaitingWallet?: boolean;
  review?: { inputCurrency: Currency; outputCurrency: Currency; inputAmount: string; outputAmount: string; inputAmountUsd?: string; outputAmountUsd?: string; chainId: number; account: string };
  status?: SwapStatus;
  totalSteps?: number;
  steps?: SwapStep[];
  currentStep?: SwapStep;
  currentStepIndex?: number;
  txHash?: string;
  orderId?: string;
  order?: Order;
  wrapTxHash?: string;
  confirmedApproval?: boolean;
  confirmedWrappedInputAddress?: string;
  approvalTxHash?: string;
  updateStore: (data: Partial<BestTradeSwapStore>) => void;
  resetStore: () => void;
};

export const useBestTradeSwapStore = create<BestTradeSwapStore>((set) => ({
  isReviewOpen: false,
  setReviewOpen: (isReviewOpen) => set({ isReviewOpen }),
  updateStore: (data: Partial<BestTradeSwapStore>) =>
    set((state) => ({ ...state, ...data })),
  resetStore: () =>
    set({
      status: undefined,
      apiUrl: undefined,
      totalSteps: undefined,
      steps: undefined,
      currentStep: undefined,
      currentStepIndex: undefined,
      txHash: undefined,
      orderId: undefined,
      order: undefined,
      wrapTxHash: undefined,
      confirmedApproval: undefined,
      confirmedWrappedInputAddress: undefined,
      approvalTxHash: undefined,
      isAwaitingWallet: false,
      review: undefined,
      reviewedQuote: undefined,
      quoteReapproval: undefined,
      error: undefined,
    }),
}));
