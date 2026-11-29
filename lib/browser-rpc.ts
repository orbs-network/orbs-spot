import { custom, http, type Chain } from "viem";

type RpcMode = "public" | "server";
const CACHE_MS = 60_000;
let modeCheck: { expires: number; promise: Promise<RpcMode> } | undefined;
const chainChecks = new Map<string, { expires: number; promise: Promise<void> }>();
const unavailableUntil = new Map<string, number>();
const RETRYABLE_READ_METHODS = new Set([
  "eth_chainId", "eth_call", "eth_getBalance", "eth_getCode", "eth_gasPrice",
  "eth_blockNumber", "eth_getTransactionReceipt", "eth_getTransactionCount",
  "eth_getBlockByNumber", "eth_estimateGas",
]);

function retryAfterMs(error: unknown): number {
  let current = error;
  for (let depth = 0; depth < 8 && current && typeof current === "object"; depth++) {
    const item = current as { status?: unknown; code?: unknown; headers?: Headers; cause?: unknown };
    if (item.status === 429 || item.code === 429) {
      const header = item.headers?.get("Retry-After");
      if (!header) return 0;
      const seconds = Number(header);
      const date = Date.parse(header);
      return Number.isFinite(seconds) ? Math.max(0, seconds * 1_000) : Number.isFinite(date) ? Math.max(0, date - Date.now()) : 0;
    }
    current = item.cause;
  }
  return 0;
}

function rateLimitDelay(error: unknown, attempt: number): number | undefined {
  let current = error;
  for (let depth = 0; depth < 8 && current && typeof current === "object"; depth++) {
    const item = current as { status?: unknown; code?: unknown; headers?: Headers; cause?: unknown };
    if (item.status === 429 || item.code === 429) {
      const requestedDelay = retryAfterMs(error);
      // Do not retry sooner than the provider asks, or keep the user waiting indefinitely.
      if (requestedDelay > 10_000) return undefined;
      return Math.max(requestedDelay, 1_000 * 2 ** attempt) + Math.random() * 500;
    }
    current = item.cause;
  }
  return undefined;
}

export async function retryRateLimitedRead<T>(request: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted();
    try { return await request(); } catch (error) {
      const delay = attempt < 2 ? rateLimitDelay(error, attempt) : undefined;
      if (delay === undefined) throw error;
      await new Promise<void>((resolve, reject) => {
        signal?.throwIfAborted();
        const abort = () => { clearTimeout(timer); reject(signal?.reason); };
        const timer = setTimeout(() => { signal?.removeEventListener("abort", abort); resolve(); }, delay);
        signal?.addEventListener("abort", abort, { once: true });
      });
    }
  }
}

export async function getBrowserRpcMode(signal?: AbortSignal): Promise<RpcMode> {
  signal?.throwIfAborted();
  if (!modeCheck || modeCheck.expires <= Date.now()) {
    const promise = (async (): Promise<RpcMode> => {
      const response = await fetch("/api/balance-rpc-mode", { cache: "no-store", signal: AbortSignal.timeout(10_000) });
      if (!response.ok) throw new Error("Failed to determine RPC mode");
      const value: unknown = await response.json();
      if (!value || typeof value !== "object" || !("mode" in value) || (value.mode !== "server" && value.mode !== "public")) {
        throw new Error("Invalid RPC mode");
      }
      return value.mode;
    })();
    modeCheck = { expires: Date.now() + CACHE_MS, promise };
    promise.catch(() => { if (modeCheck?.promise === promise) modeCheck = undefined; });
  }
  const mode = await modeCheck.promise;
  signal?.throwIfAborted();
  return mode;
}

function verifyPublicChain(chain: Chain, endpoint: string): Promise<void> {
  const key = `${chain.id}:${endpoint}`;
  const existing = chainChecks.get(key);
  if (existing && existing.expires > Date.now()) return existing.promise;
  const promise = (async () => {
    const transport = http(endpoint, { timeout: 10_000, retryCount: 0 })({ chain });
    const result = await retryRateLimitedRead(() => transport.request({ method: "eth_chainId" }));
    if (typeof result !== "string" || !/^0x[\da-f]+$/i.test(result) || BigInt(result) !== BigInt(chain.id)) {
      throw new Error("RPC endpoint returned the wrong network", { cause: { wrongRpcChain: true } });
    }
  })();
  chainChecks.set(key, { expires: Date.now() + CACHE_MS, promise });
  promise.catch(() => { if (chainChecks.get(key)?.promise === promise) chainChecks.delete(key); });
  return promise;
}

function canFailOver(error: unknown): boolean {
  let current = error;
  for (let depth = 0; depth < 8 && current && typeof current === "object"; depth++) {
    const item = current as { status?: unknown; code?: unknown; name?: unknown; wrongRpcChain?: unknown; cause?: unknown };
    if (item.wrongRpcChain || item.status === 429 || item.code === 429 ||
      (typeof item.status === "number" && item.status >= 500) ||
      item.name === "TimeoutError" || (item.name === "HttpRequestError" && item.status === undefined)) return true;
    current = item.cause;
  }
  return false;
}

/** Routes browser reads without publishing configured provider URLs or keys. */
export function browserRpcTransport(chain: Chain, signal?: AbortSignal) {
  const options = { timeout: 10_000, retryCount: 0, fetchOptions: { signal } };
  const serverTransport = http(`/api/rpc?chainId=${chain.id}`, options)({ chain });
  return custom({
    async request(args) {
      const mode = await getBrowserRpcMode(signal);
      if (mode === "public") {
        const endpoints = chain.rpcUrls.default.http;
        const canRetry = RETRYABLE_READ_METHODS.has(args.method);
        let lastError: unknown;
        for (const endpoint of endpoints) {
          if (canRetry && endpoints.length > 1 && (unavailableUntil.get(endpoint) ?? 0) > Date.now()) continue;
          try {
            await verifyPublicChain(chain, endpoint);
            signal?.throwIfAborted();
            const transport = http(endpoint, options)({ chain });
            return canRetry ? await retryRateLimitedRead(() => transport.request(args), signal) : await transport.request(args);
          } catch (error) {
            signal?.throwIfAborted();
            if (!canRetry || !canFailOver(error)) throw error;
            lastError = error;
            if (endpoints.length > 1) unavailableUntil.set(endpoint, Date.now() + Math.max(30_000, retryAfterMs(error)));
          }
        }
        throw lastError ?? new Error("Public RPC endpoints are temporarily unavailable");
      }
      return RETRYABLE_READ_METHODS.has(args.method)
        ? retryRateLimitedRead(() => serverTransport.request(args), signal)
        : serverTransport.request(args);
    },
  }, { retryCount: 0 });
}
