/* eslint-disable @typescript-eslint/no-require-imports */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const ts = require("typescript");
const { QueryClient, QueryObserver } = require("@tanstack/react-query");
const { isAddress, custom } = require("viem");
const { bsc } = require("viem/chains");

const rpcModule = new Module(`${process.cwd()}/lib/rpc-rate-limit-error.ts`, module);
rpcModule.filename = `${process.cwd()}/lib/rpc-rate-limit-error.ts`;
rpcModule.paths = module.paths;
rpcModule._compile(ts.transpileModule(fs.readFileSync(rpcModule.filename, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2017 } }).outputText, rpcModule.filename);
let rpcRequest = async () => { throw new Error("Unexpected RPC request"); };

const modulePath = `${process.cwd()}/lib/balance-client.ts`;
const loaded = new Module(modulePath, module);
loaded.filename = modulePath;
loaded.paths = module.paths;
const nativeRequire = loaded.require.bind(loaded);
loaded.require = name => ({
  "./balance-config": { MAX_BALANCE_TOKENS: 80 },
  "./browser-rpc": { getBrowserRpcMode: async () => "server", retryRateLimitedRead: fn => fn(), browserRpcTransport: () => custom({ request: (...args) => rpcRequest(...args) }, { retryCount: 0 }) },
  "./consts": { SUPPORTED_CHAINS: [bsc] },
  "./read-balances": {},
  "./rpc-rate-limit-error": rpcModule.exports,
  "./utils": { uniqueTokenAddresses: tokens => [...new Set(tokens.filter(token => token && isAddress(token)).map(token => token.toLowerCase()))] },
}[name] ?? nativeRequire(name));
loaded._compile(ts.transpileModule(fs.readFileSync(modulePath, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2017 } }).outputText, modulePath);
const { refreshTokenBalances, refreshBalancesAfterFill } = loaded.exports;
const account = "0x0000000000000000000000000000000000000001";
const a = "0x0000000000000000000000000000000000000002";
const b = "0x0000000000000000000000000000000000000003";
const c = "0x0000000000000000000000000000000000000004";
const key = ["balances", 56, account, [a, b, c].join(",")];

test("targeted reads preserve unrelated balances and full-refresh age", async () => {
  const client = new QueryClient();
  client.setQueryData(key, { [a]: "1", [b]: "2", [c]: "3" }, { updatedAt: 1000 });
  let requested;
  global.fetch = async (_url, options) => {
    requested = JSON.parse(options.body).tokens;
    return Response.json({ [a]: "11", [b]: "22" });
  };
  await refreshTokenBalances(client, 56, account, [a, b, a]);
  assert.deepEqual(requested, [a, b]);
  assert.deepEqual(client.getQueryData(key), { [a]: "11", [b]: "22", [c]: "3" });
  assert.equal(client.getQueryState(key).dataUpdatedAt, 1000);
  client.clear();
});

test("failed or missing targeted reads do not retain stale values", async () => {
  const client = new QueryClient();
  client.setQueryData(key, { [a]: "1", [b]: "2", [c]: "3" });
  global.fetch = async () => Response.json({ [a]: "11" });
  await refreshTokenBalances(client, 56, account, [a, b]);
  assert.deepEqual(client.getQueryData(key), { [a]: "11", [c]: "3" });
  global.fetch = async () => new Response("unavailable", { status: 503 });
  await assert.rejects(refreshTokenBalances(client, 56, account, [a]));
  assert.deepEqual(client.getQueryData(key), { [c]: "3" });
  client.clear();
});

test("an older response cannot overwrite a later token refresh", async () => {
  const client = new QueryClient();
  client.setQueryData(key, { [a]: "1", [b]: "2", [c]: "3" });
  let resolveFirst;
  let firstStarted;
  const started = new Promise(resolve => { firstStarted = resolve; });
  let calls = 0;
  global.fetch = async () => {
    calls++;
    if (calls === 1) {
      firstStarted();
      return new Promise(resolve => { resolveFirst = () => resolve(Response.json({ [a]: "old" })); });
    }
    return Response.json({ [a]: "new" });
  };
  const first = refreshTokenBalances(client, 56, account, [a]);
  await started;
  await refreshTokenBalances(client, 56, account, [a]);
  resolveFirst();
  await first;
  assert.equal(client.getQueryData(key)[a], "new");
  client.clear();
});

test("a full read started before a fill is cancelled before the targeted update", async () => {
  const client = new QueryClient();
  client.setQueryData(key, { [a]: "1", [b]: "2", [c]: "3" });
  let cancelled = false;
  let start;
  const started = new Promise(resolve => { start = resolve; });
  const full = client.fetchQuery({ queryKey: key, staleTime: 0, queryFn: ({ signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => { cancelled = true; reject(new Error("cancelled")); }, { once: true });
    start();
  }) }).catch(() => undefined);
  await started;
  global.fetch = async () => Response.json({ [a]: "11" });
  await refreshTokenBalances(client, 56, account, [a]);
  await full;
  assert.equal(cancelled, true);
  assert.deepEqual(client.getQueryData(key), { [a]: "11", [b]: "2", [c]: "3" });
  client.clear();
});

test("a newly started initial balance query is restarted after a targeted refresh", async () => {
  const client = new QueryClient();
  client.setQueryData(key, { [a]: "1", [b]: "2", [c]: "3" });
  let finishTarget;
  let targetStarted;
  const started = new Promise(resolve => { targetStarted = resolve; });
  global.fetch = async () => new Promise(resolve => { finishTarget = () => resolve(Response.json({ [a]: "11" })); targetStarted(); });
  const refresh = refreshTokenBalances(client, 56, account, [a]);
  await started;
  const newKey = ["balances", 56, account, [a, b].join(",")];
  let calls = 0;
  let aborted = false;
  const observer = new QueryObserver(client, { queryKey: newKey, retry: false, queryFn: ({ signal }) => {
    calls++;
    if (calls > 1) return Promise.resolve({ [a]: "11", [b]: "2" });
    return new Promise((_resolve, reject) => signal.addEventListener("abort", () => { aborted = true; reject(new Error("cancelled")); }, { once: true }));
  } });
  const unsubscribe = observer.subscribe(() => {});
  finishTarget();
  await refresh;
  while (calls < 2 || !client.getQueryData(newKey)) await new Promise(resolve => setImmediate(resolve));
  assert(aborted);
  assert.equal(calls, 2);
  assert.deepEqual(client.getQueryData(newKey), { [a]: "11", [b]: "2" });
  unsubscribe();
  client.clear();
});

test("a missing initial cache uses a full read", async () => {
  const client = new QueryClient();
  let calls = 0;
  const observer = new QueryObserver(client, { queryKey: key, enabled: false, queryFn: async () => {
    calls++;
    return { [a]: "11", [b]: "2", [c]: "3" };
  } });
  const unsubscribe = observer.subscribe(() => {});
  observer.setOptions({ queryKey: key, enabled: true, queryFn: async () => {
    calls++;
    return { [a]: "11", [b]: "2", [c]: "3" };
  } });
  await refreshTokenBalances(client, 56, account, [a]);
  assert(calls >= 1);
  assert.deepEqual(client.getQueryData(key), { [a]: "11", [b]: "2", [c]: "3" });
  unsubscribe();
  client.clear();
});

test("a fill retries only unchanged pair balances until both update", async () => {
  const client = new QueryClient();
  client.setQueryData(key, { [a]: "10", [b]: "20", [c]: "30" });
  const observer = new QueryObserver(client, { queryKey: key, queryFn: async () => ({}), staleTime: Infinity });
  const unsubscribe = observer.subscribe(() => {});
  const requested = [];
  global.fetch = async (_url, options) => {
    requested.push(JSON.parse(options.body).tokens);
    if (requested.length === 1) return Response.json({ [a]: "10", [b]: "20", [c]: "31" });
    if (requested.length === 2) return Response.json({ [a]: "9", [b]: "20" });
    return Response.json({ [b]: "22" });
  };
  const originalTimer = global.setTimeout;
  global.setTimeout = (fn, ms, ...args) => originalTimer(fn, [2000, 4000, 8000, 15000, 30000].includes(ms) ? 0 : ms, ...args);
  try {
    await refreshBalancesAfterFill(client, 56, account, [a, b], [c], "order-1");
    assert.deepEqual(requested, [[a, b, c], [a, b], [b]]);
    assert.deepEqual(client.getQueryData(key), { [a]: "9", [b]: "22", [c]: "31" });
  } finally {
    global.setTimeout = originalTimer;
    unsubscribe();
    client.clear();
  }
});

test("fill retries stop after the bounded backoff when balances never change", async () => {
  const client = new QueryClient();
  client.setQueryData(key, { [a]: "10", [b]: "20", [c]: "30" });
  const observer = new QueryObserver(client, { queryKey: key, queryFn: async () => ({}), staleTime: Infinity });
  const unsubscribe = observer.subscribe(() => {});
  let calls = 0;
  global.fetch = async () => { calls++; return Response.json({ [a]: "10", [b]: "20" }); };
  const originalTimer = global.setTimeout;
  global.setTimeout = (fn, ms, ...args) => originalTimer(fn, [2000, 4000, 8000, 15000, 30000].includes(ms) ? 0 : ms, ...args);
  try {
    await refreshBalancesAfterFill(client, 56, account, [a, b], [], "order-2");
    assert.equal(calls, 6);
  } finally {
    global.setTimeout = originalTimer;
    unsubscribe();
    client.clear();
  }
});

test("duplicate observations of one fill share the same refresh", async () => {
  const client = new QueryClient();
  client.setQueryData(key, { [a]: "10", [b]: "20" });
  let resolveRead;
  let requests = 0;
  global.fetch = async () => {
    requests++;
    return new Promise(resolve => { resolveRead = () => resolve(Response.json({ [a]: "9", [b]: "22" })); });
  };
  const first = refreshBalancesAfterFill(client, 56, account, [a, b], [], "same-fill");
  const second = refreshBalancesAfterFill(client, 56, account, [a, b], [], "same-fill");
  assert.strictEqual(first, second);
  while (!resolveRead) await new Promise(resolve => setImmediate(resolve));
  resolveRead();
  await Promise.all([first, second]);
  assert.equal(requests, 1);
  client.clear();
});

test("no extra polling continues after the wallet balance view becomes inactive", async () => {
  const client = new QueryClient();
  client.setQueryData(key, { [a]: "10", [b]: "20" });
  let requests = 0;
  global.fetch = async () => { requests++; return Response.json({ [a]: "10", [b]: "20" }); };
  const originalTimer = global.setTimeout;
  global.setTimeout = (fn, ms, ...args) => originalTimer(fn, ms === 2000 ? 0 : ms, ...args);
  try {
    await refreshBalancesAfterFill(client, 56, account, [a, b], [], "disconnected");
    assert.equal(requests, 1);
  } finally {
    global.setTimeout = originalTimer;
    client.clear();
  }
});

test("a fill without a cached baseline waits until the RPC reaches the fill block", async () => {
  const client = new QueryClient();
  client.setQueryData(key, { [c]: "30" });
  const observer = new QueryObserver(client, { queryKey: key, queryFn: async () => ({}), staleTime: Infinity });
  const unsubscribe = observer.subscribe(() => {});
  const hash = `0x${"ab".repeat(32)}`;
  let headReads = 0;
  rpcRequest = async ({ method }) => {
    if (method === "eth_getTransactionReceipt") return { transactionHash: hash, blockNumber: "0x64", status: "0x1", logs: [] };
    if (method === "eth_blockNumber") return ++headReads === 1 ? "0x63" : "0x64";
    throw new Error(`Unexpected method ${method}`);
  };
  let requestedBlock;
  global.fetch = async (_url, options) => {
    requestedBlock = JSON.parse(options.body).blockNumber;
    return Response.json({ [a]: "11", [b]: "22" });
  };
  const originalTimer = global.setTimeout;
  global.setTimeout = (fn, ms, ...args) => originalTimer(fn, [2000, 4000, 8000, 15000, 30000].includes(ms) ? 0 : ms, ...args);
  try {
    await refreshBalancesAfterFill(client, 56, account, [a, b], [], "block-proof", [hash]);
    assert.equal(headReads, 2);
    assert.equal(requestedBlock, "100");
    assert.deepEqual(client.getQueryData(key), { [a]: "11", [b]: "22", [c]: "30" });
  } finally {
    global.setTimeout = originalTimer;
    unsubscribe();
    client.clear();
  }
});
