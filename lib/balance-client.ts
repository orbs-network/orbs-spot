import { type QueryClient } from "@tanstack/react-query";
import { createPublicClient, isHash } from "viem";
import { MAX_BALANCE_TOKENS } from "./balance-config";
import { browserRpcTransport, getBrowserRpcMode, retryRateLimitedRead } from "./browser-rpc";
import { SUPPORTED_CHAINS } from "./consts";
import { readBalances } from "./read-balances";
import { uniqueTokenAddresses } from "./utils";
import { getRpcRateLimit } from "./rpc-rate-limit-error";

export type BalanceResponse = Record<string, string>;
const tokenVersions = new WeakMap<QueryClient, Map<string, number>>();
let nextTokenVersion = 0;

export async function fetchBalances({ chainId, address, tokens, signal, blockNumber }: {
  chainId?: number; address?: string; tokens: string[]; signal?: AbortSignal; blockNumber?: bigint;
}): Promise<BalanceResponse> {
  const batches = Array.from({ length: Math.ceil(tokens.length / MAX_BALANCE_TOKENS) }, (_, index) =>
    tokens.slice(index * MAX_BALANCE_TOKENS, (index + 1) * MAX_BALANCE_TOKENS));
  const mode = await getBrowserRpcMode(signal);
  if (mode === "public") {
    const chain = SUPPORTED_CHAINS.find(item => item.id === chainId);
    if (!chain || !address) throw new Error("A supported chain and wallet address are required");
    const client = createPublicClient({ chain, transport: browserRpcTransport(chain, signal) });
    const balances = await Promise.all(batches.map(batch => readBalances(client, address, batch, blockNumber)));
    return Object.assign({}, ...balances) as BalanceResponse;
  }
  const balances = await Promise.all(batches.map(async batch => {
    const response = await retryRateLimitedRead(async () => {
      const result = await fetch("/api/balances", { signal, method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chainId, address, tokens: batch, ...(blockNumber !== undefined ? { blockNumber: blockNumber.toString() } : {}) }) });
      if (result.status === 429) throw Object.assign(new Error("Balance RPC rate limited"), { status: result.status, headers: result.headers });
      return result;
    }, signal);
    if (!response.ok) throw new Error("Failed to fetch balances");
    return response.json() as Promise<BalanceResponse>;
  }));
  return Object.assign({}, ...balances) as BalanceResponse;
}

/** Refresh only changed assets in existing wallet balance caches. */
export async function refreshTokenBalances(queryClient: QueryClient, chainId: number, account: string, addresses: Array<string | undefined>, blockNumber?: bigint): Promise<BalanceResponse | undefined> {
  const tokens = uniqueTokenAddresses(addresses).sort();
  if (!tokens.length) return;
  const prefix = ["balances", chainId, account.toLowerCase()] as const;
  const cached = queryClient.getQueriesData<BalanceResponse>({ queryKey: prefix });
  if (!cached.some(([, data]) => data !== undefined)) {
    // An initial full list is needed for the selector; restart any read that
    // began before the fill so its result cannot hide the latest balances.
    await queryClient.cancelQueries({ queryKey: prefix });
    await queryClient.invalidateQueries({ queryKey: prefix });
    if (blockNumber === undefined) return queryClient.getQueriesData<BalanceResponse>({ queryKey: prefix }).find(([, data]) => data !== undefined)?.[1];
  }
  let versions = tokenVersions.get(queryClient);
  if (!versions) {
    versions = new Map();
    tokenVersions.set(queryClient, versions);
  }
  const currentVersions = new Map(tokens.map(token => {
    const key = `${chainId}:${account.toLowerCase()}:${token}`;
    const version = ++nextTokenVersion;
    versions.set(key, version);
    return [key, version] as const;
  }));
  // Preserve initial reads that do not yet have cached data. If one overlaps
  // this refresh, restart it below after the targeted result is available.
  await queryClient.cancelQueries({ queryKey: prefix, predicate: query => query.state.data !== undefined });
  let values: BalanceResponse = {};
  try {
    values = await queryClient.fetchQuery({
      queryKey: ["targeted-balances", chainId, account.toLowerCase(), tokens.join(","), Math.max(...currentVersions.values())],
      queryFn: ({ signal }) => fetchBalances({ chainId, address: account, tokens, signal, blockNumber }),
      staleTime: 0, gcTime: 60_000, retry: false,
    });
  } finally {
    // Prevent a full read started before this refresh from restoring stale values.
    const initialReads = new Set(queryClient.getQueryCache().findAll({ queryKey: prefix })
      .filter(query => query.state.data === undefined && query.state.fetchStatus === "fetching")
      .map(query => query.queryHash));
    await queryClient.cancelQueries({ queryKey: prefix });
    for (const [key, data] of queryClient.getQueriesData<BalanceResponse>({ queryKey: prefix })) {
      if (!data) continue;
      const updatedAt = queryClient.getQueryState(key)?.dataUpdatedAt;
      const watched = typeof key[3] === "string" ? new Set(key[3].split(",")) : undefined;
      const next = { ...data };
      for (const token of tokens) {
        const versionKey = `${chainId}:${account.toLowerCase()}:${token}`;
        if (versions.get(versionKey) !== currentVersions.get(versionKey)) continue;
        if (watched && !watched.has(token)) continue;
        // Missing or failed reads must not leave a stale balance looking current.
        if (values[token] === undefined) delete next[token];
        else next[token] = values[token];
      }
      queryClient.setQueryData(key, next, { updatedAt });
    }
    if (initialReads.size) {
      // These lists have no data to merge. Restart active ones rather than
      // leaving them idle and pending after their first read was cancelled.
      void queryClient.refetchQueries({ queryKey: prefix, type: "active", predicate: query => initialReads.has(query.queryHash) });
    }
    for (const [key, version] of currentVersions) {
      if (versions.get(key) === version) versions.delete(key);
    }
  }
  return values;
}

const fillRefreshes = new WeakMap<QueryClient, Map<string, Promise<void>>>();
const FILL_RETRY_DELAYS = [2_000, 4_000, 8_000, 15_000, 30_000];

/** Retry a confirmed fill while an active wallet balance still matches its pre-fill value. */
export function refreshBalancesAfterFill(queryClient: QueryClient, chainId: number, account: string,
  pair: Array<string | undefined>, additional: Array<string | undefined> = [], eventId = "", fillHashes: string[] = []): Promise<void> {
  const tokens = uniqueTokenAddresses(pair).sort();
  const extra = uniqueTokenAddresses(additional).filter(token => !tokens.includes(token));
  if (!tokens.length) return Promise.resolve();
  const scope = ["balances", chainId, account.toLowerCase()] as const;
  const hashes = [...new Set(fillHashes.filter(isHash))].sort();
  const key = `${chainId}:${account.toLowerCase()}:${tokens.join(",")}:${extra.sort().join(",")}:${eventId}:${hashes.join(",")}`;
  let ongoing = fillRefreshes.get(queryClient);
  if (!ongoing) { ongoing = new Map(); fillRefreshes.set(queryClient, ongoing); }
  const existing = ongoing.get(key);
  if (existing) return existing;

  const candidates = queryClient.getQueriesData<BalanceResponse>({ queryKey: scope })
    .sort(([a], [b]) => (queryClient.getQueryState(b)?.dataUpdatedAt ?? 0) - (queryClient.getQueryState(a)?.dataUpdatedAt ?? 0));
  const previous: BalanceResponse = {};
  // Each cached list covers a different set of tokens; use its known values.
  for (const [, data] of candidates) for (const token of tokens) {
    if (previous[token] === undefined && data?.[token] !== undefined) previous[token] = data[token];
  }
  const pending = new Set(tokens);
  const run = (async () => {
    const chain = SUPPORTED_CHAINS.find(item => item.id === chainId);
    const client = hashes.length && chain ? createPublicClient({ chain, transport: browserRpcTransport(chain) }) : undefined;
    let fillBlock: bigint | undefined;
    let rateLimitWait = 0;
    for (let attempt = 0; attempt <= FILL_RETRY_DELAYS.length; attempt++) {
      if (attempt > 0) {
        await new Promise<void>(resolve => setTimeout(resolve, Math.max(FILL_RETRY_DELAYS[attempt - 1], rateLimitWait)));
        rateLimitWait = 0;
        // A disconnected wallet or an unmounted balance view needs no polling.
        if (!queryClient.getQueryCache().findAll({ queryKey: scope, type: "active" }).length) return;
        if (typeof document !== "undefined" && document.visibilityState === "hidden") {
          await new Promise<void>(resolve => {
            const onVisibilityChange = () => {
              if (document.visibilityState === "hidden") return;
              document.removeEventListener("visibilitychange", onVisibilityChange);
              resolve();
            };
            document.addEventListener("visibilitychange", onVisibilityChange);
          });
          if (!queryClient.getQueryCache().findAll({ queryKey: scope, type: "active" }).length) return;
        }
      }
      try {
        let readBlock: bigint | undefined;
        if (hashes.length) {
          if (!client) throw new Error("Unsupported fill network");
          if (fillBlock === undefined) {
            const receipts = await Promise.all(hashes.map(hash => client.getTransactionReceipt({ hash })));
            if (receipts.some(receipt => receipt.status !== "success")) throw new Error("Fill transaction was not successful");
            fillBlock = receipts.reduce((highest, receipt) => receipt.blockNumber > highest ? receipt.blockNumber : highest, BigInt(0));
          }
          readBlock = await client.getBlockNumber({ cacheTime: 0 });
          if (readBlock < fillBlock) throw new Error("RPC has not reached the fill block");
        }
        const balances = await refreshTokenBalances(queryClient, chainId, account,
          [...pending, ...(attempt === 0 ? extra : [])], readBlock);
        for (const token of pending) {
          const value = balances?.[token];
          if (value === undefined) continue;
          if (readBlock !== undefined || (previous[token] !== undefined && value !== previous[token])) pending.delete(token);
          else if (previous[token] === undefined) previous[token] = value;
        }
        if (!pending.size) return;
      } catch (error) {
        // Temporary RPC failures are retried with the same bounded backoff.
        const retryAfter = getRpcRateLimit(error)?.retryAfter;
        if (retryAfter) {
          const seconds = Number(retryAfter);
          const date = Date.parse(retryAfter);
          rateLimitWait = Number.isFinite(seconds) ? Math.max(0, seconds * 1_000) : Number.isFinite(date) ? Math.max(0, date - Date.now()) : 0;
          if (rateLimitWait > 60_000) return;
        }
      }
    }
  })();
  ongoing.set(key, run);
  void run.finally(() => { if (ongoing.get(key) === run) ongoing.delete(key); });
  return run;
}
