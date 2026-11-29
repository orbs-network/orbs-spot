import { recordRpcRequest, rpcRateLimitResponse } from "@/lib/server/rpc-limit";
import { getTxReceipt } from "@/lib/get-tx-receipt";
import { parseSupportedChainId, RequestError } from "@/lib/server/request";
import { NextResponse } from "next/server";
import { getRpcRateLimit } from "@/lib/rpc-rate-limit-error";

const serializeBigInt = (value: unknown) => JSON.parse(JSON.stringify(value, (_, item) => typeof item === "bigint" ? item.toString() : item));

export async function GET(request: Request) {
  const limited = rpcRateLimitResponse();
  if (limited) return limited;
  try {
    const params = new URL(request.url).searchParams;
    const chainId = parseSupportedChainId(params.get("chainId"));
    recordRpcRequest("transaction-receipt", chainId);
    const hash = params.get("hash");
    if (!hash || !/^0x[0-9a-fA-F]{64}$/.test(hash)) throw new RequestError("A 32-byte transaction hash is required");
    const receipt = await getTxReceipt(chainId, hash as `0x${string}`);
    return NextResponse.json(receipt ? serializeBigInt(receipt) : { status: "pending" }, {
      status: receipt ? 200 : 202,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    const limited = getRpcRateLimit(error);
    if (limited) {
      console.warn(JSON.stringify({ event: "rpc_rate_limited", route: "transaction-receipt", chainId: Number(new URL(request.url).searchParams.get("chainId")) }));
      return NextResponse.json({ error: limited.message }, { status: 429, headers: {
        "Cache-Control": "no-store", ...(limited.retryAfter ? { "Retry-After": limited.retryAfter } : {}),
      } });
    }
    return NextResponse.json(
      { error: error instanceof RequestError ? error.message : "Failed to get transaction receipt" },
      { status: error instanceof RequestError ? error.status : 502 },
    );
  }
}
