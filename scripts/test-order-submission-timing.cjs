/* eslint-disable @typescript-eslint/no-require-imports */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const ts = require("typescript");

function loadExecutor() {
  const path = `${process.cwd()}/lib/spot/execution.ts`;
  const mod = new Module(path, module);
  mod.filename = path;
  mod.paths = module.paths;
  const native = mod.require.bind(mod);
  const mocks = {
    "./confirm-wallet-read.ts": { confirmWalletRead: async check => check() },
    "./token-utils.ts": { isNativeAddress: () => false },
    "./wallet-errors.ts": { isUserRejectedError: () => false },
  };
  mod.require = name => mocks[name] ?? native(name);
  mod._compile(ts.transpileModule(fs.readFileSync(path, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, path);
  return mod.exports;
}

test("order success is published only after the submission response", async () => {
  const { createOrderExecutor, ExecutionPhase } = loadExecutor();
  const phases = [];
  let resolveSubmission;
  let submitted;
  const requested = new Promise(resolve => { submitted = resolve; });
  const response = new Promise(resolve => { resolveSubmission = resolve; });
  const executor = createOrderExecutor(snapshot => phases.push(snapshot.phase));
  const promise = executor.submit({
    client: { chainId: 56, spenderAddress: "0x01", prepareOrder: () => ({ order: {}, signingRequest: {} }), submitOrder: () => { submitted(); return response; } },
    wallet: { assertContext: async () => {}, getAllowance: async () => "100", signOrder: async () => "0xsig" },
    account: "0x01", form: { canSubmit: true, values: { inputAmount: "1" } }, inputToken: { address: "0x02" }, outputToken: { address: "0x03" },
  });
  await requested;
  assert.equal(phases.at(-1), ExecutionPhase.SUBMITTING);
  assert.equal(phases.includes(ExecutionPhase.SUCCESS), false);
  resolveSubmission({ id: "accepted" });
  assert.equal((await promise).id, "accepted");
  assert.equal(phases.at(-1), ExecutionPhase.SUCCESS);
});
