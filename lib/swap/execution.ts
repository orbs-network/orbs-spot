import type { SubmitWithRecovery } from "../spot/submission-recovery.ts";
import { confirmWalletRead } from "../spot/confirm-wallet-read.ts";
import { assertPreparedSwapFresh, assertSignedSwapDeadline, getSwapSigningQuote, needsSwapQuoteReapproval } from "./quote-review.ts";
import {
  type Order,
  type OrderSigningRequest,
  type SpotClient,
} from "@orbs-network/spot-ui";
import { isNativeAddress } from "../spot/token-utils.ts";
import { OrderSettlementError, waitForOrder } from "./settlement.ts";
import type { BestTradeQuote } from "../types";
import { acquireSubmissionLock, isSubmissionBusy } from "../spot/submission-lock.js";
import { DEFAULT_SPOT_API_URL } from "../spot/api.ts";

export interface SwapIntent {
  account: string;
  chainId: number;
  /** ERC-20 address, including the wrapped token for native input. */
  inputToken: string;
  /** Host form address before native input normalization. */
  originalInputToken?: string;
  outputToken: string;
  amount: string;
  native: boolean;
}

const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const positiveInteger = (value: string) => /^\d+$/.test(value) && BigInt(value) > BigInt(0);

/** POST failures cannot be handled as safe wallet cancellations, even if their cause was rejected. */
export class SwapSubmissionUncertainError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause ?? "Swap submission failed."), { cause });
    this.name = "SwapSubmissionUncertainError";
  }
}

/** The refreshed quote must be reviewed before it can replace a user's minimum. */
export class SwapQuoteReapprovalRequiredError extends Error {
  constructor(readonly previousMinimum: string, readonly quote: BestTradeQuote) {
    super("Minimum received decreased. Review the updated quote before signing.");
    this.name = "SwapQuoteReapprovalRequiredError";
  }
}

function assertSwapQuoteIdentity(quote: BestTradeQuote, intent: SwapIntent): void {
  const original = quote.originalQuote;
  const request = original.request;
  const hostInputMatches = intent.originalInputToken
    ? sameAddress(quote.inToken, intent.originalInputToken)
    : intent.native ? isNativeAddress(quote.inToken) : sameAddress(quote.inToken, intent.inputToken);
  if (!hostInputMatches || !sameAddress(request.user, intent.account) ||
      !sameAddress(request.inToken, intent.inputToken) || !sameAddress(request.outToken, intent.outputToken) ||
      !sameAddress(quote.outToken, intent.outputToken) || quote.inAmount !== intent.amount ||
      request.inAmount !== intent.amount || request.chainId !== intent.chainId ||
      request.slippage !== quote.slippage || !positiveInteger(quote.minAmountOut) ||
      !positiveInteger(quote.outAmount) || quote.outAmount !== original.netAmountOut ||
      quote.minAmountOut !== original.minimumAmountOut || BigInt(quote.minAmountOut) > BigInt(quote.outAmount)) {
    throw new Error("Quote does not match the reviewed swap. Request a new quote.");
  }
}

export type SwapExecutionStep = "WRAP" | "APPROVE" | "SWAP";

export function planSwapSteps(needsWrap: boolean, approved: boolean): SwapExecutionStep[] {
  const steps: SwapExecutionStep[] = [];
  if (needsWrap) steps.push("WRAP");
  if (!approved) steps.push("APPROVE");
  steps.push("SWAP");
  return steps;
}

export interface SwapExecution {
  intent: SwapIntent;
  quote: BestTradeQuote;
  confirmedUpdate?: boolean;
  client: SpotClient;
  signal?: AbortSignal;
  /** A host can reserve wallet ownership before asynchronous configuration reads. */
  releaseWalletLock?: () => void;
  /** Reapproval keeps confirmed wallet preparation belonging to the reviewed intent. */
  reuseConfirmedWrap?: boolean;
  reuseConfirmedApproval?: boolean;
  assertWallet(): Promise<void>;
  hasAllowance(): Promise<boolean>;
  getWrappedBalance?(): Promise<string>;
  hasInputBalance(amount: string): Promise<boolean>;
  validateQuote?(quote: BestTradeQuote): void;
  wrap(amount: string): Promise<unknown>;
  approve(): Promise<unknown>;
  sign(request: OrderSigningRequest, quote: BestTradeQuote): Promise<`0x${string}`>;
  onPlan(steps: SwapExecutionStep[]): void;
  onStep(step: SwapExecutionStep, index: number): void;
  onWrapped(): void;
  onApproved(): void;
  onSubmitting?(): void;
  submitWithRecovery?: SubmitWithRecovery;
  onSubmitted(order: Order): void;
}

/** Shared by the production form and the developer's staged wallet flow. */
export function acquireSwapExecutionLock(owner: object): () => void {
  return acquireSubmissionLock(owner);
}

export const isSwapExecutionBusy = isSubmissionBusy;

interface SwapExecutorOptions {
  settle?: typeof waitForOrder;
  allowanceRetryDelayMillis?: number;
}

/** Retain confirmed wraps after rejection; serialize wallet steps through signing. */
export function createSwapExecutor({
  settle = waitForOrder,
  allowanceRetryDelayMillis = 1_000,
}: SwapExecutorOptions = {}) {
  let wrappedKey: string | undefined;
  async function execute(source: SwapExecution): Promise<{ order: Order }> {
    const release = source.releaseWalletLock ?? acquireSwapExecutionLock({});
    // Capture the client, callbacks and reviewed data before the first await.
    const input = { ...source, intent: { ...source.intent } };
    const { intent, client, signal } = input;
    let submitted = false;
    try {
      const reviewedQuote = structuredClone(input.quote);
      const key = `${intent.chainId}:${intent.account.toLowerCase()}:${intent.inputToken.toLowerCase()}:${intent.amount}`;
      const checkActive = () => {
        if (signal?.aborted) throw new DOMException("Swap execution aborted", "AbortError");
      };
      const assertWallet = async () => {
        checkActive();
        await input.assertWallet();
        checkActive();
      };
      checkActive();
      if (!positiveInteger(intent.amount)) throw new Error("Enter a valid swap amount");
      const assertIdentity = (candidate: BestTradeQuote) => {
        assertSwapQuoteIdentity(candidate, intent);
        if (client.chainId !== intent.chainId || candidate.originalQuote.request.partner !== client.partner ||
            (candidate.apiUrl ?? DEFAULT_SPOT_API_URL) !== (client.apiUrl ?? DEFAULT_SPOT_API_URL) ||
            candidate.slippage !== reviewedQuote.slippage) {
          throw new Error("Quote does not match the reviewed swap. Request a new quote.");
        }
        input.validateQuote?.(candidate);
      };
      // A fresh response cannot make a quote reviewed for another signer or
      // form eligible for this attempt.
      assertIdentity(reviewedQuote);
      await assertWallet();
      let approved: boolean;
      if (input.reuseConfirmedApproval) {
        await confirmWalletRead(async () => {
          await assertWallet();
          return input.hasAllowance();
        }, { message: "Previously confirmed approval is not available. Check your allowance before retrying.", attempts: 4, delayMillis: allowanceRetryDelayMillis, signal });
        approved = true;
      } else {
        approved = await input.hasAllowance();
      }
      checkActive();
      const amount = BigInt(intent.amount);
      let wrapAmount = intent.native ? amount : BigInt(0);
      if (intent.native && input.reuseConfirmedWrap) {
        if (!input.getWrappedBalance) throw new Error("Check the previously wrapped funds before retrying.");
        const readWrapped = input.getWrappedBalance;
        await confirmWalletRead(async () => {
          await assertWallet();
          return BigInt(await readWrapped()) >= amount;
        }, { message: "Previously wrapped funds are not available. Check your wrapped balance before retrying.", attempts: 4, delayMillis: allowanceRetryDelayMillis, signal });
        wrapAmount = BigInt(0);
      } else if (intent.native && wrappedKey === key && input.getWrappedBalance) {
        const wrappedBalance = await input.getWrappedBalance();
        checkActive();
        if (BigInt(wrappedBalance) >= amount) wrapAmount = BigInt(0);
      }
      checkActive();
      // Check the original spend before asking for any on-chain transaction.
      // A resumed wrap already verified the wrapped balance above.
      const required = intent.native ? wrapAmount : amount;
      if (required > BigInt(0) && !await input.hasInputBalance(required.toString())) {
        throw new Error("Insufficient input balance for this swap");
      }
      const steps = planSwapSteps(wrapAmount > BigInt(0), approved);
      checkActive();
      input.onPlan(steps);
      let index = 0;
      if (wrapAmount > BigInt(0)) {
        await assertWallet();
        input.onStep("WRAP", index++);
        checkActive();
        await input.wrap(wrapAmount.toString());
        wrappedKey = key;
        // A late receipt still confirms funds for the captured account, even
        // when its controller was aborted while the transaction was pending.
        input.onWrapped();
        checkActive();
      }
      if (!approved) {
        await assertWallet();
        input.onStep("APPROVE", index++);
        checkActive();
        await input.approve();
        checkActive();
      }
      await confirmWalletRead(async () => {
        await assertWallet();
        const sufficient = await input.hasAllowance();
        checkActive();
        return sufficient;
      }, { message: "Confirmed allowance is still below the swap amount", attempts: approved ? 4 : 12, delayMillis: allowanceRetryDelayMillis, signal });
      if (!approved) input.onApproved();
      const assertSpendBalance = () => confirmWalletRead(
        async () => intent.native
          ? !input.getWrappedBalance || BigInt(await input.getWrappedBalance()) >= amount
          : await input.hasInputBalance(amount.toString()),
        { message: "Insufficient input balance for this swap", attempts: wrapAmount > BigInt(0) ? 12 : 1, delayMillis: allowanceRetryDelayMillis, signal },
      );
      await assertSpendBalance();
      await assertWallet();
      const signingQuote = await getSwapSigningQuote(client, reviewedQuote, { signal, confirmedUpdate: input.confirmedUpdate });
      checkActive();
      assertIdentity(signingQuote);
      if (needsSwapQuoteReapproval(reviewedQuote, signingQuote)) {
        throw new SwapQuoteReapprovalRequiredError(reviewedQuote.minAmountOut, signingQuote);
      }
      const prepared = await client.prepareSwap({ quote: signingQuote.originalQuote, account: intent.account, signal });
      await assertWallet();
      input.onStep("SWAP", index);
      checkActive();
      assertPreparedSwapFresh(prepared, signingQuote);
      const signature = await input.sign(prepared.signingRequest, signingQuote);
      await assertSpendBalance();
      await assertWallet();
      assertSignedSwapDeadline(prepared.order);
      checkActive();
      const send = () => {
        // Persist recovery first; only then POST.
        input.onSubmitting?.();
        checkActive();
        assertSignedSwapDeadline(prepared.order);
        submitted = true;
        wrappedKey = undefined;
        release();
        return client.submitSwap(prepared.order, signature);
      };
      const order = input.submitWithRecovery
        ? await input.submitWithRecovery(prepared.order, send, input.onSubmitted)
        : await send();
      // Keep the accepted ID even when an abort happened while POST was pending.
      if (!input.submitWithRecovery) input.onSubmitted(order);
      checkActive();
      const completedOrder = await settle({ client, order, signal });
      checkActive();
      return { order: completedOrder };
    } catch (error) {
      if (error instanceof OrderSettlementError) throw error;
      if ((submitted && !input.submitWithRecovery) || (error instanceof Error && error.name === "SubmissionUnconfirmedError")) {
        throw new SwapSubmissionUncertainError(error);
      }
      throw error;
    } finally {
      release();
    }
  }
  return { execute, isBusy: isSwapExecutionBusy };
}
