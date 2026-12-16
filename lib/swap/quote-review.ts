import { isQuoteFresh, SpotError, type SpotClient, type SwapQuote } from "@orbs-network/spot-ui";
import type { BestTradeQuote } from "../types";
import { DEFAULT_SPOT_API_URL } from "../spot/api.ts";

/** Keep host display amounts and the exact SDK quote together, including native input identity. */
export function toBestTradeQuote(quote: SwapQuote, sourceToken = quote.request.inToken, apiUrl = DEFAULT_SPOT_API_URL): BestTradeQuote {
  return {
    apiUrl,
    inToken: sourceToken,
    outToken: quote.request.outToken,
    inAmount: quote.request.inAmount,
    outAmount: quote.netAmountOut,
    minAmountOut: quote.minimumAmountOut,
    slippage: quote.request.slippage,
    originalQuote: quote,
  };
}

/** Choose the fixed-input quote once, immediately before requesting a signature. */
export async function getSwapSigningQuote(client: SpotClient, reviewed: BestTradeQuote, { signal, confirmedUpdate = false }: { signal?: AbortSignal; confirmedUpdate?: boolean } = {}): Promise<BestTradeQuote> {
  signal?.throwIfAborted();
  if (isQuoteFresh(reviewed.originalQuote, 60_000)) return reviewed;
  if (confirmedUpdate) throw new PreparedSwapQuoteExpiredError();
  const quote = await client.getQuote({ ...reviewed.originalQuote.request, signal });
  return toBestTradeQuote(quote, reviewed.inToken, client.apiUrl);
}

/** A refreshed quote may improve, but never weaken, the approved protection. */
export function needsSwapQuoteReapproval(reviewed: BestTradeQuote, refreshed: BestTradeQuote): boolean {
  return BigInt(refreshed.minAmountOut) < BigInt(reviewed.minAmountOut);
}

/** Fail closed if preparation changed the minimum shown for the selected quote. */
export function assertPreparedSwapMinimum(
  prepared: Awaited<ReturnType<SpotClient["prepareSwap"]>>,
  quote: BestTradeQuote,
): void {
  if (prepared.order.witness.output.limit !== quote.minAmountOut ||
      prepared.signingRequest.typedData.message.witness.output.limit !== quote.minAmountOut) {
    throw new Error("The prepared swap minimum does not match the reviewed quote. Review a new quote before signing.");
  }
}

export class PreparedSwapQuoteExpiredError extends Error {
  constructor() {
    super("The prepared quote expired before signing. Return to review for a fresh quote.");
    this.name = "PreparedSwapQuoteExpiredError";
  }
}

/** Run synchronously at the final wallet boundary, after preparation and context reads. */
export function assertPreparedSwapFresh(
  prepared: Awaited<ReturnType<SpotClient["prepareSwap"]>>,
  quote: BestTradeQuote,
): void {
  const reviewed = quote.originalQuote;
  const actual = prepared.quote;
  if (actual.receivedAt !== reviewed.receivedAt || !isQuoteFresh(actual, 60_000)) {
    throw new PreparedSwapQuoteExpiredError();
  }
  const previous = reviewed.request;
  const next = actual.request;
  if (next.inAmount !== previous.inAmount || next.chainId !== previous.chainId ||
      next.partner !== previous.partner || next.slippage !== previous.slippage ||
      next.user.toLowerCase() !== previous.user.toLowerCase() ||
      next.inToken.toLowerCase() !== previous.inToken.toLowerCase() ||
      next.outToken.toLowerCase() !== previous.outToken.toLowerCase() ||
      actual.minimumAmountOut !== reviewed.minimumAmountOut ||
      prepared.order.witness.input.amount !== previous.inAmount ||
      prepared.signingRequest.typedData.message.witness.input.amount !== previous.inAmount) {
    throw new Error("The prepared quote does not match the reviewed swap. Return to review before signing.");
  }
  assertPreparedSwapMinimum(prepared, quote);
}

/** An expired signed payload is rejected locally; it was not sent to the service. */
export function assertSignedSwapDeadline(order: Parameters<SpotClient["submitSwap"]>[0]): void {
  const seconds = Number(order.deadline);
  if (!Number.isSafeInteger(seconds) || seconds <= 0 || Date.now() >= seconds * 1_000) {
    throw new SpotError("ORDER_EXPIRED", "The signed order expired. Return to review and sign a new order.");
  }
}
