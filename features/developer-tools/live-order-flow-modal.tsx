"use client";

import { createRecoverableSubmit, SubmissionUnconfirmedError } from "@/lib/spot/submission-recovery";
import { getWrappedNativeCurrency } from "@/lib/utils";
import { InspectOrderLink } from "@/features/eip712-inspector/inspect-order-link";
import { useMutation } from "@tanstack/react-query";
import {
  DEMO_SIGNATURE,
  DEMO_STEP_COPY,
  type DeveloperExecutionMode,
} from "./demo-order";
import { remainingWrapAmount, rewindFlow } from "./flow-navigation";
import { DownloadIntegrationButton } from "./download-integration-button";
import { formatAdvancedOrdersSdkFlow } from "./snippets/sdk-flow-examples";
import {
  type ReactElement,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { CheckIcon, RefreshCwIcon } from "lucide-react";
import { toast } from "sonner";
import { createLoadingToast } from "@/lib/loading-toast";
import { maxUint256, type Hex } from "viem";
import { useConnection } from "wagmi";
import { useConnectModal } from "@rainbow-me/rainbowkit";
import type { RePermitData } from "@orbs-network/spot-ui";
import { isNativeAddress } from "@/lib/spot/token-utils";
import type { CalculatedOrderForm } from "@orbs-network/spot-ui";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useActionHandlers } from "@/lib/hooks/use-action-handlers";
import { useBalances } from "@/lib/hooks/use-balances";
import { useSignTypedDataPayload } from "@/lib/hooks/use-sign-typed-data";
import { useApproveToken } from "@/lib/hooks/use-token-approval";
import { useGetTokenAllowance } from "@/lib/hooks/use-token-allowance";
import { useWrapNativeToken } from "@/lib/hooks/use-wrap";
import {
  isUserRejectedError,
  dismissTransactionRejectedToast,
} from "@/lib/tx-rejection";
import {
  CREATE_ORDER_CODE_SNIPPET,
  CREATED_ORDER_CODE_SNIPPET,
  FULL_ORDER_FLOW_CODE_SNIPPET,
  isApprovalValueEditable,
  isSignatureValueEditable,
  LIVE_APPROVE_TOKEN_CODE_SNIPPET,
  LIVE_CHECK_APPROVAL_CODE_SNIPPET,
  LIVE_WRAP_NATIVE_TOKEN_CODE_SNIPPET,
  SIGNATURE_EXAMPLE_CODE_SNIPPET,
} from "./snippets/code-examples";
import {
  JsonInspectorPanel,
  type CodeSnippetOptions,
  type JsonContainer,
  type JsonValue,
} from "./json-inspector";
import {
  getLiveFlowPhaseIndex,
  LiveFlowNotice,
  type LiveFlowPhase,
} from "./live-flow-notice";
import { OrdersSinkGuideLink } from "./orders-sink-guide-link";
import { DeveloperGuideLink } from "./developer-guide-link";
import { getSpotDocsHref } from "@/features/developer-tools/docs";
import { useDeveloperOrder } from "./use-developer-order";
import {
  calculateEditedOrderForm,
  getLiveOrderFormInput,
  rebuildCalculatedPermit,
  validateOrderFormInput,
} from "./order-form-calculation";
import { useSpotPartner } from "@/lib/hooks/use-spot-partner";
import { getSpotApiUrl } from "@/lib/spot/api";

type LivePermitData = RePermitData;

type DeveloperOrderStep =
  | "flow"
  | "check"
  | "sign"
  | "wrap"
  | "approve"
  | "submit"
  | "success";

type StepNavigation = {
  history: DeveloperOrderStep[];
  viewedIndex: number;
};

type StepPresentation = {
  codeSnippet: CodeSnippetOptions;
  data: JsonContainer;
  editable?: boolean;
  explanation: string;
  title: string;
};

type CreatedOrderSummary = {
  data: JsonContainer;
  id: string;
  status: "Pending";
};

const PLACEHOLDER_ACCOUNT = "0x5555555555555555555555555555555555555555";

const asRecord = (value: JsonValue | undefined) =>
  value && typeof value === "object" && !Array.isArray(value) ? value : {};

const clonePermitData = (permitData: LivePermitData) =>
  JSON.parse(JSON.stringify(permitData)) as LivePermitData;

function refreshPermitTiming(
  permitData: LivePermitData,
  freshPermitData: LivePermitData,
) {
  const nextPermitData = clonePermitData(permitData);

  nextPermitData.order.nonce = freshPermitData.order.nonce;
  nextPermitData.order.deadline = freshPermitData.order.deadline;
  nextPermitData.order.witness.nonce = freshPermitData.order.witness.nonce;
  nextPermitData.order.witness.start = freshPermitData.order.witness.start;
  nextPermitData.order.witness.deadline =
    freshPermitData.order.witness.deadline;

  return nextPermitData;
}

function refreshSignatureTiming(
  signatureData: JsonContainer,
  freshPermitData: LivePermitData,
): JsonContainer {
  const root = Array.isArray(signatureData) ? {} : signatureData;
  const message = asRecord(root.message);
  const witness = asRecord(message.witness);

  return JSON.parse(
    JSON.stringify({
      ...root,
      message: {
        ...message,
        nonce: freshPermitData.order.nonce,
        deadline: freshPermitData.order.deadline,
        witness: {
          ...witness,
          nonce: freshPermitData.order.witness.nonce,
          start: freshPermitData.order.witness.start,
          deadline: freshPermitData.order.witness.deadline,
        },
      },
    }),
  ) as JsonContainer;
}

const STEP_ACTION_LABELS: Record<DeveloperOrderStep, string> = {
  flow: "Start",
  check: "Check allowance",
  wrap: "Wrap token",
  approve: "Approve token",
  sign: "Sign order",
  submit: "Submit order",
  success: "View order",
};

const STEP_LOADING_MESSAGES: Record<
  Exclude<DeveloperOrderStep, "success">,
  string
> = {
  flow: "Starting the order flow…",
  check: "Reading the current token allowance…",
  wrap: "Waiting for the native-token wrap transaction…",
  approve: "Waiting for the token approval transaction…",
  sign: "Waiting for the wallet signature…",
  submit: "Sending the signed order to Orders Sink…",
};

function createSignatureData(
  permitData: LivePermitData,
  partner: string,
  sourceTokenAddress?: string,
  apiUrl?: string,
): JsonContainer {
  const account = permitData.order.witness.swapper || PLACEHOLDER_ACCOUNT;
  const order = {
    ...permitData.order,
    witness: {
      ...permitData.order.witness,
      swapper: account,
      output: {
        ...permitData.order.witness.output,
        recipient: permitData.order.witness.output.recipient || account,
      },
    },
  };

  return JSON.parse(
    JSON.stringify({
      partner,
      apiUrl,
      sourceTokenAddress,
      message: order,
      domain: permitData.domain,
      primaryType: permitData.primaryType,
      types: permitData.types,
      account,
    }),
  ) as JsonContainer;
}

function applySignatureData(
  permitData: LivePermitData,
  signatureData: JsonContainer,
) {
  const root = Array.isArray(signatureData) ? {} : signatureData;
  const message = asRecord(root.message);
  const permitted = asRecord(message.permitted);
  const witness = asRecord(message.witness);
  const input = asRecord(witness.input);
  const output = asRecord(witness.output);
  const chainId =
    typeof witness.chainid === "number" || typeof witness.chainid === "string"
      ? witness.chainid
      : permitData.order.witness.chainid;
  const tokenAddress =
    typeof permitted.token === "string"
      ? permitted.token
      : permitData.order.permitted.token;
  const inputTokenAddress =
    typeof input.token === "string"
      ? input.token
      : permitData.order.witness.input.token;
  const requiredAmount =
    typeof permitted.amount === "string" || typeof permitted.amount === "number"
      ? permitted.amount
      : permitData.order.permitted.amount;

  return JSON.parse(
    JSON.stringify({
      ...permitData,
      order: {
        ...permitData.order,
        ...message,
        permitted: {
          ...permitData.order.permitted,
          ...permitted,
          token: tokenAddress,
          amount: requiredAmount,
        },
        witness: {
          ...permitData.order.witness,
          ...witness,
          chainid: chainId,
          input: {
            ...permitData.order.witness.input,
            ...input,
            token: inputTokenAddress,
          },
          output: {
            ...permitData.order.witness.output,
            ...output,
          },
        },
      },
    }),
  ) as LivePermitData;
}

function getErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : "Order submission failed.";
}

type OrderFlowPhase = LiveFlowPhase<DeveloperOrderStep>;

const ALLOWANCE_PHASE: OrderFlowPhase = {
  label: "Allowance",
  effect: "Read only",
  step: "check",
};
const WRAP_PHASE: OrderFlowPhase = {
  label: "Wrap",
  effect: "Wallet transaction",
  step: "wrap",
};
const APPROVE_PHASE: OrderFlowPhase = {
  label: "Approve",
  effect: "Wallet transaction",
  step: "approve",
};
const SIGN_PHASE: OrderFlowPhase = {
  label: "Sign",
  effect: "Wallet signature",
  step: "sign",
};
const SUBMIT_PHASE: OrderFlowPhase = {
  label: "Submit",
  effect: "HTTP request",
  step: "submit",
};

function LiveOrderFlowModalContent({
  currentPermitData,
  mode,
  submitDisabled,
  trigger,
  triggerTooltip = "Open order flow",
}: {
  currentPermitData: LivePermitData;
  mode: DeveloperExecutionMode;
  submitDisabled?: boolean;
  trigger: ReactElement;
  triggerTooltip?: string;
}) {
  const isDemo = mode === "demo";
  const spot = useDeveloperOrder(mode);
  const apiUrl = spot.apiUrl;
  const [reviewedApiUrl, setReviewedApiUrl] = useState(apiUrl);
  const flowToastId = useId();
  const flowToastDismissed = useRef(false);
  const actionToastId = useId();
  const dismissFlowToast = useCallback(() => {
    flowToastDismissed.current = true;
    toast.dismiss(flowToastId);
  }, [flowToastId]);
  const { address: connectedAccount } = useConnection();
  const { openConnectModal } = useConnectModal();
  const { partner } = useSpotPartner();
  const currentSourceTokenAddress = spot.derivedFormData.srcToken?.address;
  const { setInputAmount } = useActionHandlers();
  const getTokenAllowance = useGetTokenAllowance();
  const { mutateAsync: wrapNativeToken } = useWrapNativeToken();
  const { mutateAsync: approveToken } = useApproveToken();
  const { mutateAsync: signTypedData } = useSignTypedDataPayload();
  const { refetch: refetchBalances } = useBalances();
  const dexDerivedSignatureData = useMemo(
    () =>
      createSignatureData(
        currentPermitData,
        partner,
        currentSourceTokenAddress,
        apiUrl,
      ),
    [currentPermitData, currentSourceTokenAddress, partner, apiUrl],
  );

  const calculationDefaultsJson = JSON.stringify(getLiveOrderFormInput(spot));
  const calculationDefaults = useMemo<JsonContainer>(
    () => JSON.parse(calculationDefaultsJson) as JsonContainer,
    [calculationDefaultsJson],
  );
  const calculationContext = `${currentPermitData.domain.chainId}:${currentPermitData.order.permitted.token}:${currentPermitData.order.witness.output.token}`;
  const [savedCalculationContext, setSavedCalculationContext] =
    useState<string>();
  const [calculationInput, setCalculationInput] = useState<JsonContainer>();
  const [calculatedForm, setCalculatedForm] = useState<CalculatedOrderForm>();
  const timingPermitData = useMemo(
    () =>
      calculatedForm && spot.client
        ? rebuildCalculatedPermit(
            currentPermitData,
            calculatedForm,
            connectedAccount ?? PLACEHOLDER_ACCOUNT,
            spot.client,
          )
        : currentPermitData,
    [calculatedForm, connectedAccount, currentPermitData, spot.client],
  );

  const [open, setOpen] = useState(false);
  const [triggerTooltipOpen, setTriggerTooltipOpen] = useState(false);
  const [navigation, setNavigation] = useState<StepNavigation>({
    history: ["flow"],
    viewedIndex: 0,
  });
  const [permitData, setPermitData] = useState<LivePermitData>(() =>
    clonePermitData(currentPermitData),
  );
  const [signatureData, setSignatureData] = useState<JsonContainer>(() =>
    createSignatureData(currentPermitData, partner, currentSourceTokenAddress, apiUrl),
  );
  const [sourceIsNative, setSourceIsNative] = useState(false);
  const [approvalRequired, setApprovalRequired] = useState(false);
  const [wrapAmount, setWrapAmount] = useState("0");

  const [orderSignature, setOrderSignature] = useState<Hex>();
  const [createdOrder, setCreatedOrder] = useState<CreatedOrderSummary>();
  const [showCreatedOrder, setShowCreatedOrder] = useState(false);
  const completedStepsRef = useRef({ wrappedAmount: BigInt(0) });
  const suppressTriggerTooltipRef = useRef(false);
  const step = navigation.history.at(-1) ?? "flow";
  const viewedStep = navigation.history[navigation.viewedIndex] ?? step;
  const liveFlowPhases = useMemo(() => {
    const visitedSteps = new Set(navigation.history);
    const phases: OrderFlowPhase[] = [ALLOWANCE_PHASE];

    if (sourceIsNative || visitedSteps.has("wrap")) {
      phases.push(WRAP_PHASE);
    }
    if (visitedSteps.has("approve")) {
      phases.push(APPROVE_PHASE);
    }
    phases.push(SIGN_PHASE, SUBMIT_PHASE);

    return isDemo
      ? phases.map((phase) => ({ ...phase, effect: "Simulated" }))
      : phases;
  }, [isDemo, navigation.history, sourceIsNative]);

  const advanceToStep = useCallback((nextStep: DeveloperOrderStep) => {
    setNavigation((current) => ({
      history: [...current.history, nextStep],
      viewedIndex: current.history.length,
    }));
  }, []);

  const submissionPrepared = useMemo(() => {
    const form = calculatedForm ?? spot.derivedFormData.form;
    if (!spot.client || !form.canSubmit) return undefined;
    const prepared = spot.client.prepareOrder({
      form,
      inputTokenAddress: permitData.order.permitted.token,
      outputTokenAddress: permitData.order.witness.output.token,
      account: permitData.order.witness.swapper,
    });
    // Share the exact arguments between the inspector and submission.
    return {
      ...prepared,
      order: permitData.order,
      signingRequest: {
        ...prepared.signingRequest,
        typedData: {
          domain: permitData.domain,
          types: permitData.types,
          primaryType: permitData.primaryType,
          message: permitData.order,
        },
      },
    };
  }, [calculatedForm, permitData, spot.client, spot.derivedFormData.form]);

  // Mutation state drives the UI; this synchronous lock also blocks duplicate
  // clicks before React renders the pending state. Each click runs one step.
  const executionInFlight = useRef(false);
  const { mutate: executeCurrentStep, isPending: isRunning } = useMutation({
    // Demo steps change local state only and remain usable without a connection.
    networkMode: isDemo ? "always" : "online",
    retry: false,
    mutationFn: async () => {
      if (executionInFlight.current || step === "success") return;

      executionInFlight.current = true;
      const loadingToast = createLoadingToast(actionToastId);
      loadingToast.show(
        isDemo ? "Simulating this step…" : STEP_LOADING_MESSAGES[step],
        {
          position: "bottom-right",
        },
      );

      try {
        const assertApiContext = () => {
          if (reviewedApiUrl !== getSpotApiUrl(new URLSearchParams(window.location.search))
            || spot.client?.apiUrl !== reviewedApiUrl) {
            throw new Error("Order API changed. Reopen the flow to review the selected submission service.");
          }
        };
        assertApiContext();
        if (
          `${permitData.domain.chainId}:${permitData.order.permitted.token}:${permitData.order.witness.output.token}` !==
            calculationContext ||
          (calculatedForm && savedCalculationContext !== calculationContext)
        ) {
          throw new Error(
            "The chain or token pair changed. Reopen the flow to recalculate this order.",
          );
        }
        // Demo stops here: it never reaches wallet mutations or Orders Sink.
        if (isDemo) {
          if (!spot.canDemoExecute)
            throw new Error(
              "Resolve the order inputs and wait for market data before continuing the demo.",
            );
          if (step === "flow") {
            setWrapAmount(permitData.order.permitted.amount);
            advanceToStep("check");
          } else if (step === "check") {
            setApprovalRequired(true);
            advanceToStep(sourceIsNative ? "wrap" : "approve");
          } else if (step === "wrap") {
            advanceToStep("approve");
          } else if (step === "approve") {
            advanceToStep("sign");
          } else if (step === "sign") {
            // Keep the example signature visibly invalid and never sign the payload.
            advanceToStep("submit");
          } else if (step === "submit") {
            advanceToStep("success");
          }
          toast.success(
            step === "submit"
              ? "Demo complete — no order created"
              : "Demo step complete",
            {
              id: actionToastId,
              description:
                "Simulated locally. No wallet request, transaction, or order submission.",
              position: "bottom-right",
            },
          );
          return;
        }
        if (
          !connectedAccount ||
          submitDisabled ||
          !spot.derivedFormData.form.canSubmit
        ) {
          throw new Error(
            "Connect a funded wallet and resolve the order inputs before running a real order.",
          );
        }
        if (step === "flow") {
          if (!spot.client) throw new Error("Spot client is not ready");
          const nextPermitData = rebuildCalculatedPermit(
            currentPermitData,
            calculatedForm ?? spot.derivedFormData.form,
            connectedAccount,
            spot.client,
          );
          setPermitData(nextPermitData);
          setSignatureData(
            createSignatureData(
              nextPermitData,
              partner,
              currentSourceTokenAddress,
              apiUrl,
            ),
          );
          setWrapAmount(nextPermitData.order.permitted.amount);
          advanceToStep("check");
          toast.success("Order flow started", {
            id: actionToastId,
            description: "Next, check the current token allowance.",
            position: "bottom-right",
          });
          return;
        }

        if (
          permitData.order.witness.swapper.toLowerCase() !==
          connectedAccount.toLowerCase()
        ) {
          throw new Error(
            "The wallet changed. Reopen the flow to prepare an order for this wallet.",
          );
        }

        if (step === "check") {
          const amount = permitData.order.permitted.amount;
          const tokenAddress = permitData.order.permitted.token;
          const allowance = await getTokenAllowance({
            tokenAddress,
            spenderAddress: permitData.domain.verifyingContract,
          });
          assertApiContext();
          const nextApprovalRequired = BigInt(allowance) < BigInt(amount);
          const amountToWrap = remainingWrapAmount(
            BigInt(amount),
            completedStepsRef.current.wrappedAmount,
          );

          setApprovalRequired(nextApprovalRequired);

          if (sourceIsNative && amountToWrap > BigInt(0)) {
            setWrapAmount(amountToWrap.toString());
            advanceToStep("wrap");
            toast.success("Allowance checked", {
              id: actionToastId,
              description: "Native input must be wrapped before signing.",
              position: "bottom-right",
            });
            return;
          }

          const allowanceOutcome = nextApprovalRequired
            ? "Allowance is insufficient. Token approval is required."
            : "The existing allowance is sufficient; approval is skipped.";
          advanceToStep(nextApprovalRequired ? "approve" : "sign");
          toast.success("Allowance checked", {
            id: actionToastId,
            description: allowanceOutcome,
            position: "bottom-right",
          });
          return;
        }

        if (step === "wrap") {
          const amount = remainingWrapAmount(
            BigInt(permitData.order.permitted.amount),
            completedStepsRef.current.wrappedAmount,
          );
          if (amount > BigInt(0)) {
            const { receipt } = await wrapNativeToken(amount.toString());
            if (receipt.status !== "success")
              throw new Error("Native token wrapping reverted");
            completedStepsRef.current.wrappedAmount += amount;
            assertApiContext();
          }
          advanceToStep(approvalRequired ? "approve" : "sign");
          toast.success("Native token wrapped", {
            id: actionToastId,
            description: approvalRequired
              ? "Token approval is still required."
              : "The order is ready to sign.",
            position: "bottom-right",
          });
          return;
        }

        if (step === "approve") {
          const allowance = await getTokenAllowance({
            tokenAddress: permitData.order.permitted.token,
            spenderAddress: permitData.domain.verifyingContract,
          });
          assertApiContext();
          if (BigInt(allowance) < BigInt(permitData.order.permitted.amount)) {
            await approveToken({
              amount: maxUint256.toString(),
              spenderAddress: permitData.domain.verifyingContract,
              tokenAddress: permitData.order.permitted.token,
            });
            assertApiContext();
          }
          setApprovalRequired(false);
          advanceToStep("sign");
          toast.success("Token approved", {
            id: actionToastId,
            description: "The approval transaction was confirmed on-chain.",
            position: "bottom-right",
          });
          return;
        }

        if (step === "sign") {
          if (!spot.client) throw new Error("Spot client is not ready");
          const signingTiming = rebuildCalculatedPermit(
            permitData,
            calculatedForm ?? spot.derivedFormData.form,
            connectedAccount ?? PLACEHOLDER_ACCOUNT,
            spot.client,
          );
          const freshPermitData = refreshPermitTiming(
            permitData,
            signingTiming,
          );
          const freshSignatureData = refreshSignatureTiming(
            signatureData,
            signingTiming,
          );
          const executionPermitData = applySignatureData(
            freshPermitData,
            freshSignatureData,
          );
          if (
            executionPermitData.order.permitted.amount !==
            permitData.order.permitted.amount
          ) {
            setPermitData(executionPermitData);
            setSignatureData(freshSignatureData);
            setOrderSignature(undefined);
            advanceToStep("check");
            toast.success("Order inputs refreshed", {
              id: actionToastId,
              description:
                "The amount changed, so allowance must be checked again before signing.",
              position: "bottom-right",
            });
            return;
          }

          setPermitData(executionPermitData);
          setSignatureData(freshSignatureData);

          const signature = await signTypedData({
            account: executionPermitData.order.witness.swapper,
            domain: executionPermitData.domain,
            message: executionPermitData.order as unknown as Record<
              string,
              unknown
            >,
            primaryType: executionPermitData.primaryType,
            types: executionPermitData.types,
          });
          assertApiContext();

          // Preserve the complete 65-byte EIP-712 signature returned by the wallet.
          setOrderSignature(signature);
          advanceToStep("submit");
          toast.success("Order signed", {
            id: actionToastId,
            description: "Review the signed payload before submitting it.",
            position: "bottom-right",
          });
          return;
        }

        if (step === "submit") {
          if (createdOrder) {
            setShowCreatedOrder(true);
            advanceToStep("success");
            return;
          }

          if (!orderSignature) {
            throw new Error("Sign the order before submitting it");
          }

          if (!spot.client) throw new Error("Spot client is not ready");
          if (!submissionPrepared)
            throw new Error("The prepared order is not ready");
          const client = spot.client;
          const submit = createRecoverableSubmit({
            account: submissionPrepared.order.witness.swapper, chainId: client.chainId,
            partner: client.partner, apiUrl: client.apiUrl,
          }, "advanced");
          const order = await submit(submissionPrepared.order, () =>
            client.submitOrder(submissionPrepared.order, orderSignature));

          setCreatedOrder({
            data: JSON.parse(JSON.stringify(order)) as JsonContainer,
            id: String(order.id),
            status: "Pending",
          });
          setShowCreatedOrder(false);
          advanceToStep("success");
          toast.success("Order submitted", {
            id: actionToastId,
            description: `Order ${order.id} was created successfully.`,
            position: "bottom-right",
          });
          void Promise.allSettled([
            spot.orderHistoryPanel.refetchOrders(),
            refetchBalances(),
          ]);
          return;
        }
      } finally {
        executionInFlight.current = false;
      }
    },
    onError: (executionError) => {
      if (isUserRejectedError(executionError)) {
        dismissTransactionRejectedToast({
          id: actionToastId,
          position: "bottom-right",
        });
      } else {
        const errorMessage = getErrorMessage(executionError);
        toast.error(executionError instanceof SubmissionUnconfirmedError ? "Order submission unconfirmed" : "Order step failed", {
          id: actionToastId,
          description: errorMessage,
          position: "bottom-right",
        });
      }
    },
  });

  useEffect(() => {
    if (!open || isRunning || orderSignature || step === "success") return;

    const refreshTimer = window.setTimeout(() => {
      setPermitData((current) =>
        refreshPermitTiming(current, timingPermitData),
      );
      setSignatureData((current) =>
        refreshSignatureTiming(current, timingPermitData),
      );
    }, 0);

    return () => window.clearTimeout(refreshTimer);
  }, [timingPermitData, isRunning, open, orderSignature, step]);

  const handleTriggerTooltipOpenChange = useCallback((nextOpen: boolean) => {
    if (nextOpen && suppressTriggerTooltipRef.current) return;

    setTriggerTooltipOpen(nextOpen);
  }, []);

  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      if (!nextOpen && isRunning) return;

      setTriggerTooltipOpen(false);

      if (!nextOpen) {
        suppressTriggerTooltipRef.current = true;
      }

      if (nextOpen) {
        setReviewedApiUrl(apiUrl);
        flowToastDismissed.current = false;
        const nextPermitData = clonePermitData(currentPermitData);
        setCalculationInput(undefined);
        setCalculatedForm(undefined);
        setSavedCalculationContext(undefined);
        setPermitData(nextPermitData);
        setSignatureData(
          createSignatureData(
            nextPermitData,
            partner,
            currentSourceTokenAddress,
            apiUrl,
          ),
        );
        setSourceIsNative(isNativeAddress(currentSourceTokenAddress ?? ""));
        setNavigation({
          history: ["flow"],
          viewedIndex: 0,
        });
        setApprovalRequired(false);
        setWrapAmount(nextPermitData.order.permitted.amount);
        setOrderSignature(undefined);
        setCreatedOrder(undefined);
        setShowCreatedOrder(false);
        completedStepsRef.current = { wrappedAmount: BigInt(0) };
      } else if (step === "success" && !isDemo) {
        setInputAmount("");
      }

      setOpen(nextOpen);
    },
    [
      currentPermitData,
      currentSourceTokenAddress,
      isRunning,
      isDemo,
      partner,
      setInputAmount,
      step,
      apiUrl,
    ],
  );



  const handleSaveSignSnippet = useCallback(
    (nextSignatureData: JsonContainer) => {
      const refreshedSignatureData = refreshSignatureTiming(
        nextSignatureData,
        timingPermitData,
      );
      const nextPermitData = applySignatureData(
        permitData,
        refreshedSignatureData,
      );

      setSignatureData(refreshedSignatureData);
      setPermitData(nextPermitData);
      setWrapAmount(nextPermitData.order.permitted.amount);
      setOrderSignature(undefined);
    },
    [timingPermitData, permitData],
  );

  const handleSaveCalculation = useCallback(
    (data: JsonContainer) => {
      if (!spot.client) throw new Error("Spot client is not ready");
      const form = calculateEditedOrderForm(data);
      const nextPermitData = rebuildCalculatedPermit(
        currentPermitData,
        form,
        connectedAccount ?? PLACEHOLDER_ACCOUNT,
        spot.client,
      );
      setCalculationInput(data);
      setCalculatedForm(form);
      setSavedCalculationContext(calculationContext);
      setPermitData(nextPermitData);
      setSignatureData(
        createSignatureData(nextPermitData, partner, currentSourceTokenAddress, apiUrl),
      );
      setWrapAmount(nextPermitData.order.permitted.amount);
      setOrderSignature(undefined);
      setCreatedOrder(undefined);
      setShowCreatedOrder(false);
      setApprovalRequired(false);
      setNavigation({ history: ["flow"], viewedIndex: 0 });
    },
    [
      calculationContext,
      connectedAccount,
      currentPermitData,
      currentSourceTokenAddress,
      partner,
      spot.client,
      apiUrl,
    ],
  );

  const presentation = useMemo<StepPresentation>(() => {
    const tokenAddress = permitData.order.permitted.token;

    if (viewedStep === "flow") {
      return {
        codeSnippet: FULL_ORDER_FLOW_CODE_SNIPPET,
        data: calculationInput ?? calculationDefaults,
        editable: !isRunning && step !== "success",
        explanation:
          "Edit the inline calculation inputs and save to rebuild the live RePermit data before checking allowance and signing. Examples target @orbs-network/spot-ui 2.2.0 or later.",
        title: "Advanced Orders Typescript SDK flow",
      };
    }

    if (viewedStep === "check") {
      return {
        codeSnippet: LIVE_CHECK_APPROVAL_CODE_SNIPPET,
        data: {
          amount: permitData.order.permitted.amount,
          spender: permitData.domain.verifyingContract,
          tokenAddress,
        } as JsonContainer,
        explanation:
          "Read the current ERC-20 allowance and compare it with the required order amount. This phase is read-only and never opens the wallet or sends a transaction.",
        title: "Check token allowance",
      };
    }

    if (viewedStep === "wrap") {
      return {
        codeSnippet: LIVE_WRAP_NATIVE_TOKEN_CODE_SNIPPET,
        data: { amount: wrapAmount, tokenAddress } as JsonContainer,
        explanation:
          "Deposit the required native amount into its wrapped-token contract. This is an on-chain wallet transaction.",
        title: "Wrap native token",
      };
    }

    if (viewedStep === "approve") {
      return {
        codeSnippet: LIVE_APPROVE_TOKEN_CODE_SNIPPET,
        data: {
          spender: permitData.domain.verifyingContract,
          tokenAddress,
        } as JsonContainer,
        explanation:
          "The allowance check confirmed that approval is required. This on-chain wallet transaction approves basePermitData.domain.verifyingContract as the spender.",
        title: "Approve token",
      };
    }

    if (viewedStep === "sign") {
      return {
        codeSnippet: SIGNATURE_EXAMPLE_CODE_SNIPPET,
        data: signatureData,
        editable: !isRunning,
        explanation:
          "Prepare the calculated order with client.prepareOrder, then sign its typed data directly with walletClient.signTypedData. Edit the message object directly in the signing snippet to update the live order.",
        title: "Sign order",
      };
    }

    if (isDemo && viewedStep === "success") {
      return {
        codeSnippet: {
          language: "JSON",
          syntaxLanguage: "json",
          fileName: "demo-result.json",
          copyLabel: "Copy demo result",
          format: (data) => JSON.stringify(data, null, 2),
        },
        data: JSON.parse(
          JSON.stringify({
            demo: true,
            submitted: false,
            id: "demo-order-not-submitted",
            status: "simulated",
            order: permitData.order,
          }),
        ) as JsonContainer,
        explanation: DEMO_STEP_COPY.success,
        title: "Demo complete — no order created",
      };
    }

    if (viewedStep === "success" && showCreatedOrder && createdOrder) {
      return {
        codeSnippet: CREATED_ORDER_CODE_SNIPPET,
        data: createdOrder.data,
        explanation:
          "This is the actual order record returned by Orders Sink, including its service-managed ID, metadata, digest, and timestamps.",
        title: "Created order response",
      };
    }

    if (viewedStep === "submit" || viewedStep === "success") {
      const signedOrder = JSON.parse(
        JSON.stringify({
          signature: isDemo
            ? DEMO_SIGNATURE
            : (orderSignature ?? "0x<65-byte-eip-712-signature>"),
          order: submissionPrepared?.order,
          demo: isDemo,
        }),
      ) as JsonContainer;

      return {
        codeSnippet: CREATE_ORDER_CODE_SNIPPET,
        data: signedOrder,
        explanation:
          viewedStep === "submit"
            ? "Submit the prepared order and its unchanged signature with client.submitOrder. This phase is an HTTP request and does not open the wallet or send a blockchain transaction."
            : "Orders Sink accepted the signed order. Its identifier and current status remain visible above until you open Order History or close this dialog.",
        title:
          viewedStep === "success" ? "Order created" : "Submit signed order",
      };
    }

    throw new Error(`Unsupported developer order step: ${viewedStep}`);
  }, [
    isDemo,
    submissionPrepared,
    calculationInput,
    calculationDefaults,
    step,
    createdOrder,
    isRunning,
    orderSignature,
    permitData,
    showCreatedOrder,
    signatureData,
    viewedStep,
    wrapAmount,
  ]);

  const actionLabel = isDemo
    ? (
        {
          flow: "Start demo",
          check: "Simulate allowance check",
          wrap: "Simulate wrap",
          approve: "Simulate approval",
          sign: "Simulate signature",
          submit: "Simulate submission",
          success: "Close demo",
        } satisfies Record<DeveloperOrderStep, string>
      )[step]
    : step === "success" && showCreatedOrder
      ? "Close"
      : STEP_ACTION_LABELS[step];
  const disabledReason =
    step === "success"
      ? undefined
      : (isDemo ? !spot.canDemoExecute : submitDisabled)
        ? "Resolve the current form or quote issue before running this step."
        : undefined;
  const guideSection = "prepare-and-submit-an-order";
  const selectablePhaseIndexes = useMemo(
    () =>
      isRunning
        ? []
        : Array.from(
            new Set(
              navigation.history
                .map((historyStep) =>
                  getLiveFlowPhaseIndex(historyStep, liveFlowPhases, "success"),
                )
                .filter(
                  (phaseIndex) =>
                    phaseIndex >= 0 && phaseIndex < liveFlowPhases.length,
                ),
            ),
          ),
    [isRunning, liveFlowPhases, navigation.history],
  );
  const handleReturnToStep = useCallback(
    (targetIndex: number) => {
      if (isRunning) return;
      const next = rewindFlow(navigation, targetIndex);
      if (next === navigation) return;
      if (next.history.at(-1) !== "submit") {
        setOrderSignature(undefined);
        setCreatedOrder(undefined);
      }
      setShowCreatedOrder(false);
      setNavigation(next);
    },
    [isRunning, navigation],
  );

  const handleSelectPhase = useCallback(
    (phaseIndex: number) => {
      const targetIndex = navigation.history.findLastIndex(
        (historyStep) =>
          getLiveFlowPhaseIndex(historyStep, liveFlowPhases, "success") ===
          phaseIndex,
      );
      handleReturnToStep(targetIndex);
    },
    [handleReturnToStep, liveFlowPhases, navigation.history],
  );

  useEffect(() => {
    if (!open || viewedStep === "flow" || flowToastDismissed.current) {
      toast.dismiss(flowToastId);
      return;
    }

    toast.custom(
      () => (
        <LiveFlowNotice
          actualStep={step}
          flowStep="flow"
          flowSummary="Wrap / Approve appear only if needed"
          flowTitle={isDemo ? "Demo order flow" : "Real order flow"}
          onDismiss={dismissFlowToast}
          onSelectPhase={handleSelectPhase}
          phases={liveFlowPhases}
          progressLabel="Order creation progress"
          selectablePhaseIndexes={selectablePhaseIndexes}
          successStep="success"
          successTitle={
            isDemo ? "Demo complete · No order created" : "Order complete"
          }
          viewedStep={viewedStep}
        />
      ),
      {
        id: flowToastId,
        closeButton: false,
        dismissible: false,
        duration: Infinity,
        position: "top-right",
        unstyled: true,
      },
    );
  }, [
    dismissFlowToast,
    isDemo,
    flowToastId,
    handleSelectPhase,
    liveFlowPhases,
    open,
    step,
    selectablePhaseIndexes,
    viewedStep,
  ]);

  useEffect(
    () => () => {
      toast.dismiss(flowToastId);
    },
    [flowToastId],
  );

  return (
    <Dialog open={open} dismissible={!isRunning} onOpenChange={handleOpenChange}>
      <Tooltip
        action
        open={triggerTooltipOpen}
        onOpenChange={handleTriggerTooltipOpenChange}
      >
        <TooltipTrigger
          asChild
          onBlur={() => {
            suppressTriggerTooltipRef.current = false;
          }}
          onPointerMove={() => {
            suppressTriggerTooltipRef.current = false;
          }}
        >
          <DialogTrigger asChild>{trigger}</DialogTrigger>
        </TooltipTrigger>
        <TooltipContent>{triggerTooltip}</TooltipContent>
      </Tooltip>
      <DialogContent
        presentation="center"
        onInteractOutside={(event) => event.preventDefault()}
        showCloseButton
        className="h-[min(1040px,98dvh)] max-w-[960px] max-md:h-[90dvh] max-md:grid-rows-[auto_minmax(0,1fr)] grid-rows-[minmax(0,1fr)] gap-0 overscroll-contain p-0 [&>button[data-slot=dialog-close]]:right-2 [&>button[data-slot=dialog-close]]:top-2 [&>button[data-slot=dialog-close]]:grid [&>button[data-slot=dialog-close]]:size-12 [&>button[data-slot=dialog-close]]:place-items-center [&>button[data-slot=dialog-close]>svg]:size-6"
      >
        <DialogTitle className="sr-only">Order execution</DialogTitle>
        <div className="flex h-full min-h-0 flex-col overflow-hidden">
          <div className="min-h-0 flex-1 overflow-hidden">
            <JsonInspectorPanel
              data={presentation.data}
              editable={presentation.editable}
              codeSnippet={presentation.codeSnippet}
              codeScrollResetKey={viewedStep}
              codeSnippetState="active"
              description=""
              explanation={
                isDemo ? DEMO_STEP_COPY[viewedStep] : presentation.explanation
              }
              explanationDisplay="tooltip"
              headerBackAction={
                navigation.viewedIndex > 0 && !isRunning
                  ? {
                      ariaLabel: "View previous order step",
                      onClick: () =>
                        handleReturnToStep(navigation.viewedIndex - 1),
                    }
                  : undefined
              }
              validate={
                viewedStep === "flow" ? validateOrderFormInput : undefined
              }
              isValueEditable={
                viewedStep === "flow"
                  ? (path) => path[0] === "formParams"
                  : viewedStep === "sign"
                    ? isSignatureValueEditable
                    : viewedStep === "approve"
                      ? isApprovalValueEditable
                      : undefined
              }
              onSave={
                viewedStep === "flow"
                  ? handleSaveCalculation
                  : step === "sign"
                    ? handleSaveSignSnippet
                    : undefined
              }
              resetData={
                viewedStep === "flow"
                  ? calculationDefaults
                  : viewedStep === "sign"
                    ? dexDerivedSignatureData
                    : undefined
              }
              title={
                isDemo && viewedStep !== "success"
                  ? `Demo · ${presentation.title}`
                  : presentation.title
              }
              codeToolbarAction={
                <DownloadIntegrationButton
                  flow="advanced-orders"
                  getCode={() =>
                    formatAdvancedOrdersSdkFlow(
                      calculationInput ?? calculationDefaults,
                    )
                  }
                />
              }
              viewModeAction={
                <div className="flex w-full min-w-0 flex-wrap items-center justify-between gap-3">
                  <div className="flex min-w-0 flex-1 basis-full flex-wrap items-center gap-2 sm:basis-0">
                    {(viewedStep === "sign" ||
                      viewedStep === "submit" ||
                      viewedStep === "success") && (
                      <InspectOrderLink
                        getDraft={() => {
                          const signed = !isDemo && Boolean(orderSignature);
                          const unsigned = asRecord(signatureData);
                          const payload = signed
                            ? {
                                domain: permitData.domain,
                                types: permitData.types,
                                primaryType: permitData.primaryType,
                                message: permitData.order,
                              }
                            : {
                                domain: unsigned.domain,
                                types: unsigned.types,
                                primaryType: unsigned.primaryType,
                                message: unsigned.message,
                              };
                          const expected = createSignatureData(
                            timingPermitData,
                            partner,
                            currentSourceTokenAddress,
                            apiUrl,
                          );
                          const tokens = [
                            isNativeAddress(spot.derivedFormData.srcToken?.address ?? "")
                              ? getWrappedNativeCurrency(Number(permitData.domain.chainId))
                              : spot.derivedFormData.srcToken,
                            spot.derivedFormData.dstToken,
                          ]
                            .filter((token) => token !== undefined)
                            .map((token) => ({
                              address: token.address,
                              symbol: token.symbol,
                              decimals: token.decimals,
                            }));
                          return {
                            typedData: payload,
                            context: { expected, tokens, demo: isDemo },
                          };
                        }}
                      />
                    )}
                    <DeveloperGuideLink
                      baseHref={getSpotDocsHref("/advanced-orders/direct")}
                    >
                      API only
                    </DeveloperGuideLink>
                    <DeveloperGuideLink
                      baseHref={getSpotDocsHref("/advanced-orders/react")}
                    >
                      React SDK
                    </DeveloperGuideLink>
                    {viewedStep === "flow" ? (
                      <DeveloperGuideLink
                        baseHref={getSpotDocsHref(
                          "/advanced-orders/typescript",
                        )}
                      />
                    ) : (
                      <OrdersSinkGuideLink section={guideSection} />
                    )}
                  </div>
                  <div className="ml-auto flex shrink-0 items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      disabled={isRunning}
                      onClick={() => handleOpenChange(false)}
                    >
                      Close
                    </Button>
                    {!isDemo && !connectedAccount ? (
                      <Button
                        data-submit-button
                        type="button"
                        onClick={() => openConnectModal?.()}
                      >
                        Connect Wallet
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        onClick={() => {
                          if (step === "success") {
                            if (isDemo) {
                              handleOpenChange(false);
                              return;
                            }
                            if (!showCreatedOrder) {
                              setShowCreatedOrder(true);
                              return;
                            }

                            handleOpenChange(false);
                            return;
                          }

                          void executeCurrentStep();
                        }}
                        disabled={
                          step !== "success" &&
                          (Boolean(disabledReason) || isRunning)
                        }
                        isLoading={isRunning}
                      >
                        {step === "success" && (
                          <CheckIcon aria-hidden="true" className="size-4" />
                        )}
                        {actionLabel}
                      </Button>
                    )}
                  </div>
                </div>
              }
            />
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function LiveOrderFlowModal({
  mode,
  submitDisabled,
  trigger,
  triggerTooltip = "Open order flow",
}: {
  mode: DeveloperExecutionMode;
  submitDisabled?: boolean;
  trigger: ReactElement;
  triggerTooltip?: string;
}) {
  const spot = useDeveloperOrder();
  const currentPermitData = spot.derivedFormData.rePermitData;
  const configError = spot.configuration.error;
  const configLoading = spot.configuration.loading;
  const retryConfig = spot.configuration.retry;

  if (!currentPermitData) {
    if (configError) {
      return (
        <Button
          data-developer-trigger
          type="button"
          variant="outline"
          size="lg"
          onClick={() => void retryConfig()}
          className="h-12 rounded-[14px] border-destructive/55 text-destructive "
        >
          <RefreshCwIcon aria-hidden="true" className="size-4" />
          Retry config
        </Button>
      );
    }

    return (
      <Button
        data-submit-button
        type="button"
        variant="default"
        size="lg"
        isLoading={configLoading}
        disabled
        className="h-12 w-full rounded-[14px]"
      >
        {mode === "demo" ? "Place demo order" : "Place order"}
      </Button>
    );
  }

  return (
    <LiveOrderFlowModalContent
      mode={mode}
      currentPermitData={currentPermitData}
      submitDisabled={submitDisabled}
      trigger={trigger}
      triggerTooltip={triggerTooltip}
    />
  );
}
