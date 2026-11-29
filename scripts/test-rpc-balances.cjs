/* eslint-disable @typescript-eslint/no-require-imports */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const ts = require("typescript");
const { createPublicClient, custom } = require("viem");
const { bsc } = require("viem/chains");

function load(file, mocks = {}) {
  const path = `${process.cwd()}/${file}`;
  const mod = new Module(path, module);
  mod.filename = path;
  mod.paths = module.paths;
  const native = mod.require.bind(mod);
  mod.require = name => mocks[name] ?? native(name);
  mod._compile(ts.transpileModule(fs.readFileSync(path, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2017 } }).outputText, path);
  return mod.exports;
}
const rateErrors = load("lib/rpc-rate-limit-error.ts");
const utils = { getTokenKey: token => token.toLowerCase(), isNativeAddress: token => /^0x0{40}$/i.test(token), uniqueTokenAddresses: tokens => tokens };
const { readBalances } = load("lib/read-balances.ts", { "./rpc-rate-limit-error": rateErrors, "./balance-config": { MAX_BALANCE_TOKENS: 80 }, "./utils": utils });
const account = "0x0000000000000000000000000000000000000001";
const token = "0x0000000000000000000000000000000000000002";

test("a rate-limited multicall propagates a 429 instead of an empty success", async () => {
  const client = createPublicClient({ chain: bsc, transport: custom({ request: async () => { throw Object.assign(new Error("rate limited"), { status: 429 }); } }, { retryCount: 0 }) });
  await assert.rejects(readBalances(client, account, [token]), error => error instanceof rateErrors.RpcRateLimitError);
});

test("an individual contract failure remains an unavailable balance", async () => {
  const client = { multicall: async () => [{ status: "failure", error: new Error("token reverted") }], getBalance: async () => 0n };
  assert.deepEqual(await readBalances(client, account, [token]), {});
});
