import type { SpotClient, SwapQuote } from "@orbs-network/spot-ui";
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
export async function getSwapSigningQuote(client: SpotClient, reviewed: BestTradeQuote, signal?: AbortSignal): Promise<BestTradeQuote> {
  signal?.throwIfAborted();
  const ageMillis = Date.now() - reviewed.originalQuote.receivedAt;
  if (ageMillis <= 60_000) return reviewed;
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
