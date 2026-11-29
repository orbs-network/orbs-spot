import { recordRpcRequest, rpcRateLimitResponse } from "@/lib/server/rpc-limit";
import { NextRequest, NextResponse } from "next/server";
import { assertRpcChain, getRpcUrl, RpcConfigurationError } from "@/lib/rpc-url";
import { parseSupportedChainId, readJsonBody, RequestError } from "@/lib/server/request";
import { validateRpcRequest } from "@/lib/server/rpc-request";
import { getRpcRateLimit } from "@/lib/rpc-rate-limit-error";

export async function POST(request: NextRequest) {
  const limited = rpcRateLimitResponse();
  if (limited) return limited;
  try {
    const chainId = parseSupportedChainId(request.nextUrl.searchParams.get("chainId"));
    recordRpcRequest("rpc", chainId);
    const body = await readJsonBody(request);
    validateRpcRequest(body);
    await assertRpcChain(chainId);
    request.signal.throwIfAborted();
    const response = await fetch(getRpcUrl(chainId), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(12_000)]),
      cache: "no-store",
    });
    if (response.status === 429) {
      console.warn(JSON.stringify({ event: "rpc_rate_limited", route: "rpc", chainId }));
      const retryAfter = response.headers.get("Retry-After");
      return NextResponse.json({ error: "RPC rate limit reached. Please retry shortly." }, {
        status: 429,
        headers: { "Cache-Control": "no-store", ...(retryAfter ? { "Retry-After": retryAfter } : {}) },
      });
    }
    if (!response.ok) throw new Error("Upstream RPC failed");
    const payload: unknown = await response.json();
    const calls = Array.isArray(payload) ? payload : [payload];
    if (calls.some(item => item && typeof item === "object" && "error" in item && item.error &&
      typeof item.error === "object" && "code" in item.error && item.error.code === 429)) {
      console.warn(JSON.stringify({ event: "rpc_rate_limited", route: "rpc", chainId }));
    }
    return NextResponse.json(payload, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const limited = getRpcRateLimit(error);
    if (limited) {
      console.warn(JSON.stringify({ event: "rpc_rate_limited", route: "rpc", chainId: Number(request.nextUrl.searchParams.get("chainId")) }));
      return NextResponse.json({ error: limited.message }, { status: 429, headers: {
        "Cache-Control": "no-store", ...(limited.retryAfter ? { "Retry-After": limited.retryAfter } : {}),
      } });
    }
    return NextResponse.json(
      { error: error instanceof RequestError || error instanceof RpcConfigurationError ? error.message : "Network request failed. Please retry." },
      { status: error instanceof RequestError ? error.status : 502 },
    );
  }
}
