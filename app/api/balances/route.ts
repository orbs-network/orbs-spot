import { recordRpcRequest, rpcRateLimitResponse } from "@/lib/server/rpc-limit";
import { getBalances, MAX_BALANCE_TOKENS } from "@/lib/get-balances";
import { isNativeAddress, uniqueTokenAddresses } from "@/lib/utils";
import { isRecord, parseSupportedChainId, readJsonBody, RequestError } from "@/lib/server/request";
import { NextResponse } from "next/server";
import { isAddress } from "viem";
import { getRpcRateLimit } from "@/lib/rpc-rate-limit-error";

export async function POST(request: Request) {
  const limited = rpcRateLimitResponse();
  if (limited) return limited;
  let chainId: number | undefined;
  try {
    const body = await readJsonBody(request);
    if (!isRecord(body)) throw new RequestError("A JSON object is required");
    chainId = parseSupportedChainId(body.chainId);
    recordRpcRequest("balances", chainId);
    const { address, tokens } = body;
    const blockNumber = body.blockNumber;
    if (blockNumber !== undefined && (typeof blockNumber !== "string" || !/^\d{1,20}$/.test(blockNumber))) {
      throw new RequestError("blockNumber must be a non-negative decimal block number");
    }
    if (typeof address !== "string" || !isAddress(address)) throw new RequestError("A valid wallet address is required");
    if (!Array.isArray(tokens) || tokens.length > MAX_BALANCE_TOKENS) {
      throw new RequestError(`tokens must be an array of at most ${MAX_BALANCE_TOKENS} addresses`);
    }
    if (tokens.some(token => typeof token !== "string" || (!isNativeAddress(token) && !isAddress(token)))) {
      throw new RequestError("tokens must be valid token addresses");
    }
    const balances = await getBalances(chainId, address, uniqueTokenAddresses(tokens), blockNumber === undefined ? undefined : BigInt(blockNumber as string));
    return NextResponse.json(balances, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const limited = getRpcRateLimit(error);
    if (limited) {
      console.warn(JSON.stringify({ event: "rpc_rate_limited", route: "balances", chainId }));
      return NextResponse.json({ error: limited.message }, { status: 429, headers: {
        "Cache-Control": "no-store", ...(limited.retryAfter ? { "Retry-After": limited.retryAfter } : {}),
      } });
    }
    return NextResponse.json(
      { error: error instanceof RequestError ? error.message : "Failed to get balances" },
      { status: error instanceof RequestError ? error.status : 502 },
    );
  }
}
