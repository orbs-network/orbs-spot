import type { CodeSnippetOptions, JsonContainer } from "@/features/developer-tools/json-inspector";
import { getOrderFormFieldExplanation } from "../order-form-field-explanations.ts";

const NATIVE_ADDRESS_HELPER = `const isNativeAddress = (address: string) =>
  address.toLowerCase() === "0x0000000000000000000000000000000000000000"
  || address.toLowerCase() === "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";`;

const SWAP_SETTLEMENT_CODE = `async function waitForSwap(client: SpotClient, accepted: Order, signal?: AbortSignal): Promise<Order> {
  // Keep the accepted identity; a timeout or stopped poll does not prove failure.
  const deadline = accepted.deadline + 60_000;
  if (!Number.isFinite(deadline) || accepted.deadline <= 0) throw new Error("Missing swap deadline; check order history");
  let latest = accepted;
  while (Date.now() < deadline) {
    signal?.throwIfAborted();
    if (latest.status === OrderStatus.Completed) return latest;
    if (latest.status === OrderStatus.Cancelled || latest.status === OrderStatus.Expired) {
      throw new Error("Swap " + latest.status.toLowerCase() + "; inspect history for partial fills");
    }
    const timeout = AbortSignal.timeout(Math.max(1, Math.min(10_000, deadline - Date.now())));
    const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let current: Order | undefined;
    try {
      current = await client.getOrder({ orderId: accepted.id, signal: requestSignal });
    } catch {
      signal?.throwIfAborted(); // Retry status reads only; never repeat submission.
    }
    if (current && current.id === accepted.id && current.chainId === accepted.chainId) latest = current;
    if (latest.status !== OrderStatus.Open) continue;
    await new Promise<void>((resolve, reject) => {
      const finish = () => { signal?.removeEventListener("abort", abort); resolve(); };
      const timer = setTimeout(finish, Math.min(2_000, Math.max(0, deadline - Date.now())));
      const abort = () => { clearTimeout(timer); signal?.removeEventListener("abort", abort); reject(signal?.reason); };
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) abort();
    });
  }
  if (latest.status === OrderStatus.Completed) return latest;
  if (latest.status === OrderStatus.Cancelled || latest.status === OrderStatus.Expired) {
    throw new Error("Swap " + latest.status.toLowerCase() + "; inspect history for partial fills");
  }
  throw new Error("Swap settlement is unconfirmed. Check order history before retrying.");
}`;

const TRANSACTION_CONFIRMATION_CODE = `async function waitForTransactionConfirmation(hash: Hash) {
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error("Transaction reverted");
  return receipt;
}`;

const WALLET_CONFIRMATION_HELPERS = `
const wrappedNativeAbi = parseAbi(["function deposit() payable"]);

${TRANSACTION_CONFIRMATION_CODE}`;

const ADVANCED_ALLOWANCE_CODE = `function readAllowance(inputToken: Address, account: Address, spender: Address) {
  return publicClient.readContract({
    address: inputToken, abi: erc20Abi, functionName: "allowance",
    args: [account, spender],
  });
}`;

const ADVANCED_WRAP_CODE = `async function wrapNativeToken(inputToken: Address, amount: bigint, account: Address) {
  const hash = await walletClient.writeContract({
    address: inputToken, abi: wrappedNativeAbi, functionName: "deposit",
    value: amount, account, chain: walletClient.chain,
  });
  await waitForTransactionConfirmation(hash);
}`;

const ADVANCED_APPROVAL_CODE = `async function approveToken(inputToken: Address, spender: Address, amount: bigint, account: Address) {
  let allowance = await readAllowance(inputToken, account, spender);
  if (allowance < amount) {
    const hash = await walletClient.writeContract({
      address: inputToken, abi: erc20Abi, functionName: "approve",
      args: [spender, maxUint256], account, chain: walletClient.chain,
    });
    await waitForTransactionConfirmation(hash);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      allowance = await readAllowance(inputToken, account, spender);
      if (allowance >= amount) break;
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
    if (allowance < amount) {
      throw new Error("Approval is not yet available; check allowance before retrying");
    }
  }
}

${ADVANCED_ALLOWANCE_CODE}`;

const ADVANCED_SIGN_CODE = `const prepared = client.prepareOrder({
  form,
  inputTokenAddress: inputToken,
  outputTokenAddress: input.outputToken,
  account,
});
const { signerAddress, typedData: message } = prepared.signingRequest;
const signature = await walletClient.signTypedData({
  domain: message.domain,
  types: message.types,
  primaryType: message.primaryType,
  message: { ...message.message },
  account: signerAddress,
});`;

const ADVANCED_SUBMIT_CODE = `// Submit exactly this prepared order with its unchanged signature, once.
return await client.submitOrder(prepared.order, signature);`;

const ADVANCED_CLIENT_HELPER = `let clientPromise: ReturnType<typeof createClient> | undefined;

function getClient() {
  clientPromise ??= createClient(partner, chain.id).catch((error) => {
    clientPromise = undefined;
    throw error;
  });
  return clientPromise;
}`;

function clientApiOptions(data?: JsonContainer): string {
  return data && !Array.isArray(data) && typeof data.apiUrl === "string"
    ? `, { apiUrl: ${JSON.stringify(data.apiUrl)} }` : "";
}

function formatAdvancedClientHelper(data?: JsonContainer): string {
  return ADVANCED_CLIENT_HELPER.replace("createClient(partner, chain.id)",
    `createClient(partner, chain.id${clientApiOptions(data)})`);
}

export function formatAdvancedOrdersSdkFlow(data: JsonContainer = {}): string {
  const params = Array.isArray(data) ? {} : data.formParams ?? {};
  const calculationInput = JSON.stringify(params, null, 2)
    .replace(/"orderType": "(TWAP|LIMIT|STOP_LOSS|TAKE_PROFIT)"/, '"orderType": OrderType.$1');
  return `// advanced-orders.ts — requires @orbs-network/spot-ui 2.2.0 or later.
// Adapt chain, partner, wallet provider, token addresses, and calculation inputs to your app.
// The embedded calculation is a saved snapshot; request a current quote when inputs change.
// Call createAdvancedOrderFlow only from an explicit user action. Submission returns acceptance.
// For host guards and recovery, follow lib/spot/execution.ts in the reference app.
import { calculateOrder, createClient, OrderType, Partners, type CalculateOrderFormParams } from "@orbs-network/spot-ui";
import { createPublicClient, createWalletClient, custom, erc20Abi, http, maxUint256, parseAbi, type Address, type EIP1193Provider, type Hash } from "viem";
import { polygon } from "viem/chains";

// Browser example: use the chain selected in the host wallet.
${NATIVE_ADDRESS_HELPER}

const chain = polygon;
const partner = Partners.External;
const provider = (window as Window & { ethereum?: EIP1193Provider }).ethereum;
if (!provider) throw new Error("A browser wallet is required");
const publicClient = createPublicClient({ chain, transport: http() });
const walletClient = createWalletClient({ chain, transport: custom(provider) });

export type OrderInput = {
  inputToken: Address;
  outputToken: Address;
  wrappedNativeToken: Address;
};

// Inspector snapshot for reference. Supply current inputs and quote when submitting.
export const savedFormParams: CalculateOrderFormParams = ${calculationInput};

export async function createAdvancedOrderFlow(account: Address, input: OrderInput, formParams: CalculateOrderFormParams) {
  const form = calculateOrder(formParams);
  if (!form.canSubmit) throw new Error("Resolve the order form errors first");

  const client = await getClient();
  const sourceIsNative = isNativeAddress(input.inputToken);
  const inputToken = sourceIsNative ? input.wrappedNativeToken : input.inputToken;

  const amount = BigInt(form.inputAmount.raw);
  const spender = client.spenderAddress;

  if (sourceIsNative) await wrapNativeToken(inputToken, amount, account);
  await approveToken(inputToken, spender, amount, account);

${ADVANCED_SIGN_CODE.split("\n").map((line) => "  " + line).join("\n")}
${ADVANCED_SUBMIT_CODE.split("\n").map((line) => "  " + line).join("\n")}
}
${WALLET_CONFIRMATION_HELPERS}

// Host usage: const order = await createAdvancedOrderFlow(account, currentOrderInput, currentFormParams);
// If submission is ambiguous, reconcile history before creating another order.


${ADVANCED_WRAP_CODE}

${ADVANCED_APPROVAL_CODE}

${formatAdvancedClientHelper(data)}
`;
}

export const ADVANCED_ORDERS_SDK_FLOW: CodeSnippetOptions = {
  copyLabel: "Copy code",
  fileName: "advanced-orders.ts",
  format: formatAdvancedOrdersSdkFlow,
  getFieldExplanation: getOrderFormFieldExplanation,
  inlineEditable: true,
  inlineEditRoot: ["formParams"],
  language: "TypeScript",
  syntaxLanguage: "typescript",
  hideStatusLabel: true,
};

export type AdvancedOrdersSdkStep = "check" | "wrap" | "approve" | "sign" | "submit";

export function formatAdvancedOrdersSdkStep(step: AdvancedOrdersSdkStep, data?: JsonContainer): string {
  const orderMessage = data && !Array.isArray(data) ? data.message : undefined;
  const signCode = orderMessage && typeof orderMessage === "object"
    ? ADVANCED_SIGN_CODE.replace(
        "  message: { ...message.message },",
        `  // message: { ...message.message },
  message: ${JSON.stringify(orderMessage, null, 2).split("\n").join("\n  ")},`,
      )
    : ADVANCED_SIGN_CODE;
  const payload = data && !Array.isArray(data) ? data : undefined;
  const submitCode = payload?.order && typeof payload.signature === "string"
    ? `import type { RePermitOrder } from "@orbs-network/spot-ui";

${payload.demo ? "// Demo only: the signature is a placeholder. This call is not executed." : "// Submit the exact prepared order and unchanged wallet signature shown below."}
return await client.submitOrder(
  ${JSON.stringify(payload.order, null, 2).split("\n").join("\n  ")} as RePermitOrder,
  ${JSON.stringify(payload.signature)}
);`
    : ADVANCED_SUBMIT_CODE;
  const sections = {
    check: ADVANCED_ALLOWANCE_CODE,
    wrap: ADVANCED_WRAP_CODE,
    approve: ADVANCED_APPROVAL_CODE,
    sign: `import type { CalculatedOrderForm } from "@orbs-network/spot-ui";

export async function signOrder(account: Address, input: OrderInput, form: CalculatedOrderForm) {
  const client = await getClient();
  if (!form.canSubmit) throw new Error("Resolve the order form errors first");
  const inputToken = isNativeAddress(input.inputToken) ? input.wrappedNativeToken : input.inputToken;

${signCode.split("\n").map((line) => "  " + line).join("\n")}
  return { prepared, signature };
}

${formatAdvancedClientHelper(data)}`,
    submit: submitCode,
  };
  return `// From advanced-orders.ts; uses the same clients and order values.
${sections[step]}
`;
}

const SWAP_ALLOWANCE_CODE = `async function hasEnoughAllowance(token: Address, account: Address, spender: Address, amount: bigint) {
  return await publicClient.readContract({
    address: token, abi: erc20Abi, functionName: "allowance", args: [account, spender],
  }) >= amount;
}`;

const SWAP_WRAP_CODE = `async function wrapNativeToken(token: Address, amount: bigint, account: Address) {
  const hash = await walletClient.writeContract({
    address: token, abi: wrappedNativeAbi, functionName: "deposit",
    value: amount, account, chain,
  });
  return waitForTransactionConfirmation(hash);
}`;

const SWAP_APPROVAL_CODE = `async function approveTokenIfNeeded(token: Address, account: Address, spender: Address, amount: bigint, signal?: AbortSignal) {
  if (await hasEnoughAllowance(token, account, spender, amount)) return;
  signal?.throwIfAborted();
  const hash = await walletClient.writeContract({
    address: token, abi: erc20Abi, functionName: "approve",
    args: [spender, maxUint256], account, chain,
  });
  await waitForTransactionConfirmation(hash);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    signal?.throwIfAborted();
    if (await hasEnoughAllowance(token, account, spender, amount)) return;
    if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  throw new Error("Approval is not available. Check allowance before retrying.");
}`;

const SWAP_SIGN_CODE = `// Requote the same spend only before signing. Never weaken the approved minimum.
const reviewedMinimum = quote.minimumAmountOut;
const needsRefresh = !isQuoteFresh(quote, 60_000);
if (needsRefresh) quote = await client.getQuote({ ...request, user: account, signal: input.signal });
function assertSigningQuote(candidate: SwapQuote) {
  const next = candidate.request;
  if (next.inAmount !== request.inAmount || next.chainId !== request.chainId ||
      next.partner !== request.partner || next.slippage !== request.slippage ||
      next.user.toLowerCase() !== (needsRefresh ? account : request.user).toLowerCase() ||
      next.inToken.toLowerCase() !== request.inToken.toLowerCase() ||
      next.outToken.toLowerCase() !== request.outToken.toLowerCase() ||
      !/^\\d+$/.test(candidate.minimumAmountOut) || !/^\\d+$/.test(candidate.netAmountOut) ||
      BigInt(candidate.minimumAmountOut) <= BigInt(0) || BigInt(candidate.minimumAmountOut) > BigInt(candidate.netAmountOut)) {
    throw new Error("The new quote does not match the reviewed swap");
  }
  if (BigInt(candidate.minimumAmountOut) < BigInt(reviewedMinimum)) {
    // Show the old and new minimum in the host UI and require a new confirmation.
    throw new SwapQuoteReapprovalRequired(reviewedMinimum, candidate);
  }
}
assertSigningQuote(quote);
assertQuoteValue(quote);
const prepared = await client.prepareSwap({ quote, account, signal: input.signal });
await assertContext();
// Preparation and wallet-context checks can take long enough to age the exact quote.
if (prepared.quote.receivedAt !== quote.receivedAt || !isQuoteFresh(prepared.quote, 60_000)) {
  throw new Error("The prepared quote expired. Review a fresh quote before signing.");
}
assertSigningQuote(prepared.quote);
const { signerAddress, typedData } = prepared.signingRequest;
if (prepared.quote.minimumAmountOut !== quote.minimumAmountOut ||
    prepared.order.witness.input.amount !== request.inAmount ||
    typedData.message.witness.input.amount !== request.inAmount ||
    prepared.order.witness.output.limit !== quote.minimumAmountOut ||
    typedData.message.witness.output.limit !== quote.minimumAmountOut) {
  throw new Error("The prepared swap does not match the reviewed spend and minimum");
}
const signature = await walletClient.signTypedData({
  ...typedData,
  message: { ...typedData.message },
  account: signerAddress,
});`;

const SWAP_SUBMIT_CODE = `// Submission accepts an order; it does not confirm a fill.
function assertSignedDeadline() {
  const seconds = Number(prepared.order.deadline);
  if (!Number.isSafeInteger(seconds) || seconds <= 0 || Date.now() >= seconds * 1_000) {
    throw new SpotError("ORDER_EXPIRED", "The signed order expired. Review and sign a new order.");
  }
}
assertSignedDeadline();
// Persist the exact intent fingerprint before invoking send; never persist the signature.
const order = await input.submissionJournal.submitOnce(scope, prepared.order, () => {
  input.signal?.throwIfAborted();
  assertSignedDeadline();
  // Once sent, allow the response to confirm acceptance even if local tracking stops.
  return client.submitSwap(prepared.order, signature);
});
// Retain order.id for history/reconciliation if tracking stops or times out.
const completed = await waitForSwap(client, order, input.signal);
return completed;`;

export function formatSpotSwapSdkFlow(data: JsonContainer = {}): string {
  const root = Array.isArray(data) ? {} : data;
  const chainId = typeof root.chainId === "number" ? root.chainId : 137;
  const partner = typeof root.partner === "string" && root.partner ? root.partner : "external";
  return `// spot-swap.ts — requires @orbs-network/spot-ui 2.2.14 or later.
// Adapt chain, partner, and wallet provider to your app; reuse existing wallet services.
// Get a current client.getQuote for the selected pair and show its minimum before calling swapFlow.
// Supply inAmount to quote spending or outAmount to quote a receive target, in token base units.
// Keep the same token pair and freeze the returned quote.request.inAmount as the reviewed spend.
// Implement pauseQuotes/resumeQuotes using your host UI.
// Call swapFlow only from an explicit user action; it waits for a completed fill.
// Use a durable submission journal; see lib/spot/submission-recovery.ts in the reference app.
import { createClient, getTokenUsd, isQuoteFresh, OrderStatus, Partners, SpotError, type Order, type SpotClient, type SwapQuote } from "@orbs-network/spot-ui";
import BN from "bignumber.js";
import { createPublicClient, createWalletClient, custom, erc20Abi, http, maxUint256, parseAbi, type Address, type EIP1193Provider, type Hash } from "viem";
import * as chains from "viem/chains";

${NATIVE_ADDRESS_HELPER}

const chainId = ${chainId};
const chain = Object.values(chains).find((value) => value.id === chainId);
if (!chain) throw new Error("Unsupported chain");
// Use the same partner for quoting and submission. Select your configured partner here.
const partner = ${JSON.stringify(partner)} as Partners;
const provider = (window as Window & { ethereum?: EIP1193Provider }).ethereum;
if (!provider) throw new Error("A browser wallet is required");
const publicClient = createPublicClient({ chain, transport: http() });
const walletClient = createWalletClient({ chain, transport: custom(provider) });
let clientPromise: Promise<SpotClient> | undefined;
function getClient() {
  clientPromise ??= createClient(partner, chainId${clientApiOptions(data)}).catch((error) => {
    clientPromise = undefined;
    throw error;
  });
  return clientPromise;
}
let busy = false;

type SubmissionScope = { account: Address; chainId: number; partner: Partners; apiUrl: string };
type SubmissionJournal = {
  // Must block while this wallet/chain/partner/API has an unresolved intent, even after reload.
  assertCanSubmit(scope: SubmissionScope): void;
  // Persist a fingerprint before calling send exactly once. Retain it on ambiguous failures.
  // Clear only after matching acceptance or a definitive pre-POST failure (e.g. ORDER_EXPIRED).
  // A history miss is not proof of failure. Reconcile without replaying or storing signatures.
  submitOnce(scope: SubmissionScope, order: Parameters<SpotClient["submitSwap"]>[0], send: () => Promise<Order>): Promise<Order>;
};

export class SwapQuoteReapprovalRequired extends Error {
  constructor(readonly previousMinimum: string, readonly quote: SwapQuote) {
    super("Minimum received decreased. Review and confirm the new quote.");
  }
}

export type SwapInput = {
  quote: SwapQuote; // Input or output-target quote; display its minimum unchanged in host review.
  sourceToken: Address;
  inputTokenDecimals: number; // Decimals from the host token registry.
  wrappedNativeTokenAddress: Address; // Chain configuration, never taken from an untrusted quote.
  signal?: AbortSignal; // Abort on unmount, account/chain change, or cancellation.
  pauseQuotes(): Promise<void>; // Pause polling and cancel in-flight quote requests.
  resumeQuotes(): void;
  submissionJournal: SubmissionJournal;
};

export async function swapFlow(account: Address, input: SwapInput) {
  if (busy) throw new Error("A swap is already being submitted");
  busy = true; // Retain the lock through settlement, including wallet prompts.
  try {
    let quote = structuredClone(input.quote);
    await input.pauseQuotes();
    const client = await getClient();
    const scope = { account, chainId: client.chainId, partner: client.partner, apiUrl: client.apiUrl };
    input.submissionJournal.assertCanSubmit(scope);
    const request = quote.request;
    async function assertContext() {
      input.signal?.throwIfAborted();
      const [addresses, chainId] = await Promise.all([walletClient.getAddresses(), walletClient.getChainId()]);
      input.signal?.throwIfAborted();
      if (chainId !== request.chainId || addresses[0]?.toLowerCase() !== account.toLowerCase()) {
        throw new Error("Wallet changed. Review the swap again.");
      }
    }
    await assertContext();
    // The connected signer is explicit, including for a disconnected preview quote.
    // Validate the signer, chain, partner, token pair, and quote minimum before wallet actions.
    if (request.chainId !== client.chainId || request.partner !== client.partner
        || !/^\\d+$/.test(quote.netAmountOut) || !/^\\d+$/.test(quote.minimumAmountOut)
        || BigInt(quote.minimumAmountOut) <= BigInt(0) || BigInt(quote.minimumAmountOut) > BigInt(quote.netAmountOut)) {
      throw new Error("Quote does not match the selected Spot configuration");
    }
    const token = request.inToken as Address;
    const amount = BigInt(request.inAmount); // Resolved spend, including for an output target.
    const nativeInput = isNativeAddress(input.sourceToken);
    if ((nativeInput ? input.wrappedNativeTokenAddress : input.sourceToken).toLowerCase() !== token.toLowerCase()) {
      throw new Error("Quote input does not match the selected token or configured wrapped native token");
    }
    if (!Number.isInteger(input.inputTokenDecimals) || input.inputTokenDecimals < 0 || input.inputTokenDecimals > 255) {
      throw new Error("Provide valid input token decimals");
    }
    const inputPrice = await getTokenUsd({ tokenAddress: token, chainId, signal: input.signal });
    await assertContext();
    function assertQuoteValue(quote: SwapQuote) {
      // Value the fixed input with the token's independently fetched USD price.
      const valueUsd = BN(quote.request.inAmount).shiftedBy(-input.inputTokenDecimals).times(inputPrice);
      if (!valueUsd.isFinite() || valueUsd.lt(10)) throw new Error("A quote worth at least $10 with a USD value is required");
    }
    assertQuoteValue(quote);
    async function assertSpendBalance() {
      const balance = await publicClient.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [account] });
      await assertContext();
      if (balance < amount) throw new Error("Insufficient input token balance");
    }
    if (nativeInput) {
      const balance = await publicClient.getBalance({ address: account });
      if (balance < amount) throw new Error("Insufficient native input balance");
      await assertContext();
      await wrapNativeToken(token, amount, account);
      // A retry must select the wrapped token or explicitly reuse this confirmed deposit.
    }
    await assertContext();
    await approveTokenIfNeeded(token, account, client.spenderAddress, amount, input.signal);
    await assertSpendBalance();
    await assertContext();
${SWAP_SIGN_CODE.split("\n").map((line) => "    " + line).join("\n")}
    await assertSpendBalance();
    await assertContext();
${SWAP_SUBMIT_CODE.split("\n").map((line) => "    " + line).join("\n")}
  } finally {
    busy = false;
    input.resumeQuotes();
  }
}
${WALLET_CONFIRMATION_HELPERS}

${SWAP_ALLOWANCE_CODE}

${SWAP_WRAP_CODE}

${SWAP_APPROVAL_CODE}

${SWAP_SETTLEMENT_CODE}

// Reconcile any unresolved journal entry by exact intent in the original account history.
`;
}

export const SPOT_SWAP_SDK_FLOW: CodeSnippetOptions = {
  copyLabel: "Copy code",
  fileName: "spot-swap.ts",
  format: formatSpotSwapSdkFlow,
  language: "TypeScript",
  syntaxLanguage: "typescript",
  hideStatusLabel: true,
};

export function formatSpotSwapSdkStep(step: "check" | "wrap" | "approve" | "sign" | "swap", data?: JsonContainer): string {
  const root = data && !Array.isArray(data) ? data : {};
  const sections = {
    check: `${SWAP_ALLOWANCE_CODE}\n\nconst approved = await hasEnoughAllowance(quote.request.inToken as Address, account, client.spenderAddress, BigInt(quote.request.inAmount));`,
    wrap: SWAP_WRAP_CODE,
    approve: `${SWAP_ALLOWANCE_CODE}\n\n${SWAP_APPROVAL_CODE}\n\nawait approveTokenIfNeeded(quote.request.inToken as Address, account, client.spenderAddress, BigInt(quote.request.inAmount), input.signal);`,
    sign: SWAP_SIGN_CODE,
    swap: `${root.demo ? "// Demo only: no wallet signature or order is submitted.\n" : ""}${SWAP_SUBMIT_CODE}\n\n${SWAP_SETTLEMENT_CODE}`,
  };
  return `// From spot-swap.ts; uses the same client, reviewed quote, and connected wallet.\n${sections[step]}\n`;
}
