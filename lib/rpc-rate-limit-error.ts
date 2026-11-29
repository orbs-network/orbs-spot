export class RpcRateLimitError extends Error {
  constructor(public readonly retryAfter?: string) {
    super("RPC rate limit reached. Please retry shortly.");
  }
}

export function getRpcRateLimit(error: unknown): RpcRateLimitError | undefined {
  let current = error;
  for (let depth = 0; depth < 8 && current && typeof current === "object"; depth++) {
    if (current instanceof RpcRateLimitError) return current;
    const item = current as { status?: unknown; code?: unknown; headers?: Headers; cause?: unknown };
    if (item.status === 429 || item.code === 429) return new RpcRateLimitError(item.headers?.get("Retry-After") ?? undefined);
    current = item.cause;
  }
}
