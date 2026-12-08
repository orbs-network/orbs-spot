import assert from "node:assert/strict";
import { test } from "node:test";
import { createClient } from "@orbs-network/spot-ui";
import { createSwapExecutor } from "../lib/swap/execution.ts";
import { toBestTradeQuote } from "../lib/swap/quote-review.ts";

const native = "0x" + "0".repeat(40);
const account = "0x" + "a".repeat(40);
const inputToken = "0x" + "1".repeat(40);
const outputToken = "0x" + "2".repeat(40);
const contract = "0x" + "3".repeat(40);
const request = { user: account, inToken: inputToken, outToken: outputToken, inAmount: "100", chainId: 137, partner: "external", slippage: 0.5 };
const quote = () => ({ request, receivedAt: Date.now(), netAmountOut: "200", minimumAmountOut: "198", amountOut: "200", feeAmount: "0" });
const config = {
  domain: { chainId: 137, verifyingContract: contract }, primaryType: "Order", types: {},
  order: { spender: contract, permitted: {}, witness: { chainid: 137, exchange: { adapter: contract }, input: {}, output: {} } },
};

async function setup(t, { initialAge = 0, walletDelay = 0, signDelay = 0, refreshed = {}, failRefresh = false } = {}) {
  t.mock.timers.enable({ apis: ["Date"], now: 1_900_000_000_000 });
  const calls = { wraps: 0, approvals: 0, refreshes: 0, signatures: [], posts: [] };
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (new URL(url).pathname === "/quote") {
      assert.equal(calls.approvals, 1, "wait for wallet transactions before refreshing");
      assert.equal(calls.signatures.length, 0, "never refresh a signed order");
      const body = JSON.parse(options.body);
      assert.equal(body.inAmount, request.inAmount);
      assert.equal(body.outAmount, undefined);
      assert.equal(body.slippage, 50);
      assert.equal(body.user, request.user);
      calls.refreshes++;
      if (failRefresh) return Response.json({ message: "Unavailable" }, { status: 503 });
      return Response.json({ ...quote(), ...refreshed });
    }
    assert.equal(new URL(url).pathname, "/config", "unexpected SDK request");
    return Response.json(config);
  });
  const client = await createClient("external", 137, { disableAnalytics: true });
  let allowanceReads = 0;
  let balanceReads = 0;
  const executor = createSwapExecutor({ allowanceRetryDelayMillis: 0, settle: async ({ order }) => order });
  const input = {
    client: {
      ...client,
      submitSwap: async (order, signature) => {
        assert.deepEqual(order, calls.signatures.at(-1).typedData.message);
        calls.posts.push(signature);
        return { id: "accepted" };
      },
    },
    intent: { account, chainId: 137, inputToken, originalInputToken: native, outputToken, amount: "100", native: true },
    quote: toBestTradeQuote({ ...quote(), requestedOutAmount: "198", receivedAt: Date.now() - initialAge }, native),
    assertWallet: async () => {},
    hasInputBalance: async () => true,
    // Confirmed receipts can precede the RPC's latest allowance and balance.
    hasAllowance: async () => calls.approvals > 0 && ++allowanceReads > 4,
    getWrappedBalance: async () => ++balanceReads < 3 ? "0" : "100",
    wrap: async () => { calls.wraps++; },
    approve: async () => { calls.approvals++; t.mock.timers.tick(walletDelay); },
    sign: async (request, signingQuote) => {
      assert.equal(signingQuote.minAmountOut, request.typedData.message.witness.output.limit);
      calls.signatures.push(request);
      if (calls.signatures.length === 1) t.mock.timers.tick(signDelay);
      return "0x" + calls.signatures.length.toString().padStart(2, "0");
    },
    onPlan() {}, onStep() {}, onWrapped() {}, onApproved() {}, onSubmitted() {},
  };
  return { execute: () => executor.execute(input), calls };
}

test("a quote exactly 60 seconds old after wrapping and approval submits without requoting", async t => {
  const { execute, calls } = await setup(t, { walletDelay: 60_000 });
  assert.deepEqual(await execute(), { order: { id: "accepted" } });
  assert.equal(calls.wraps, 1);
  assert.equal(calls.approvals, 1);
  assert.equal(calls.refreshes, 0);
  assert.deepEqual(calls.posts, ["0x01"]);
  assert.equal(Number(calls.signatures[0].typedData.message.deadline) * 1000, Date.now() + 180_000);
});

test("an older quote refreshes once for the fixed spend and signs the new lower minimum", async t => {
  const { execute, calls } = await setup(t, { walletDelay: 60_001, refreshed: { netAmountOut: "198", minimumAmountOut: "197" } });
  await execute();
  assert.equal(calls.refreshes, 1);
  assert.deepEqual(calls.signatures.map(s => s.typedData.message.witness.output.limit), ["197"]);
  assert.deepEqual(calls.posts, ["0x01"]);
});

test("a quote already stale on entry refreshes only after approval", async t => {
  const { execute, calls } = await setup(t, { initialAge: 70_000, walletDelay: 70_000 });
  await execute();
  assert.equal(calls.refreshes, 1);
  assert.equal(calls.posts.length, 1);
});

test("a 61-second wallet signature submits the original order once without another quote", async t => {
  const { execute, calls } = await setup(t, { signDelay: 61_000 });
  await execute();
  assert.equal(calls.refreshes, 0);
  assert.equal(calls.signatures.length, 1);
  assert.deepEqual(calls.posts, ["0x01"]);
});

test("a failed refresh stops before signing or submitting", async t => {
  const { execute, calls } = await setup(t, { walletDelay: 60_001, failRefresh: true });
  await assert.rejects(execute());
  assert.equal(calls.refreshes, 1);
  assert.equal(calls.signatures.length, 0);
  assert.equal(calls.posts.length, 0);
});

test("a signature past the order deadline cannot be submitted", async t => {
  const { execute, calls } = await setup(t, { signDelay: 180_001 });
  await assert.rejects(execute(), /signed order expired/);
  assert.equal(calls.refreshes, 0);
  assert.equal(calls.posts.length, 0);
});
