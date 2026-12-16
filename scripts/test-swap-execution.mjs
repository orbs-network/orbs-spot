import assert from "node:assert/strict";
import { test } from "node:test";
import { createClient, isQuoteFresh, SpotError } from "@orbs-network/spot-ui";
import { createSwapExecutor, SwapQuoteReapprovalRequiredError } from "../lib/swap/execution.ts";
import { toBestTradeQuote } from "../lib/swap/quote-review.ts";
import { formatSpotSwapSdkFlow, formatSpotSwapSdkStep } from "../features/developer-tools/snippets/sdk-flow-examples.ts";
import ts from "typescript";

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

async function setup(t, { initialAge = 0, walletDelay = 0, signDelay = 0, refreshed = {}, failRefresh = false, preparedMinimum, preparedInput, prepareDelay = 0, finalWalletDelay = 0 } = {}) {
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
  let preparedOnce = false;
  let allowanceReads = 0;
  let balanceReads = 0;
  const executor = createSwapExecutor({ allowanceRetryDelayMillis: 0, settle: async ({ order }) => order });
  const input = {
    client: {
      ...client,
      prepareSwap: async args => {
        const prepared = await client.prepareSwap(args);
        if (preparedMinimum !== undefined) {
          // Even when the displayed quote is unchanged, the signable payload must match.
          prepared.signingRequest.typedData.message.witness.output.limit = preparedMinimum;
        }
        if (preparedInput !== undefined) prepared.signingRequest.typedData.message.witness.input.amount = preparedInput;
        t.mock.timers.tick(prepareDelay);
        preparedOnce = true;
        return prepared;
      },
      submitSwap: async (order, signature) => {
        assert.deepEqual(order, calls.signatures.at(-1).typedData.message);
        calls.posts.push(signature);
        return { id: "accepted" };
      },
    },
    intent: { account, chainId: 137, inputToken, originalInputToken: native, outputToken, amount: "100", native: true },
    quote: toBestTradeQuote({ ...quote(), requestedOutAmount: "198", receivedAt: Date.now() - initialAge }, native),
    assertWallet: async () => {
      if (preparedOnce && calls.signatures.length === 0) t.mock.timers.tick(finalWalletDelay);
    },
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
  return { execute: (overrides = {}) => executor.execute({ ...input, ...overrides }), calls };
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

test("a lower refreshed minimum requires explicit review before any signature or POST", async t => {
  const { execute, calls } = await setup(t, { walletDelay: 60_001, refreshed: { netAmountOut: "198", minimumAmountOut: "197" } });
  let reapproval;
  await assert.rejects(execute(), error => {
    if (!(error instanceof SwapQuoteReapprovalRequiredError)) return false;
    assert.equal(error.previousMinimum, "198");
    assert.equal(error.quote.minAmountOut, "197");
    assert.equal(error.quote.inAmount, "100");
    reapproval = error.quote;
    return true;
  });
  assert.equal(calls.refreshes, 1);
  assert.deepEqual(calls.signatures, []);
  assert.deepEqual(calls.posts, []);

  // The app calls the executor again only after the user confirms this quote.
  await execute({ quote: reapproval, confirmedUpdate: true, reuseConfirmedWrap: true, reuseConfirmedApproval: true });
  assert.equal(calls.refreshes, 1);
  assert.equal(calls.wraps, 1);
  assert.equal(calls.approvals, 1);
  assert.deepEqual(calls.signatures.map(s => s.typedData.message.witness.output.limit), ["197"]);
  assert.deepEqual(calls.posts, ["0x01"]);
});

test("an expired confirmed update returns to review without another quote or signature", async t => {
  const { execute, calls } = await setup(t, { initialAge: 60_001 });
  await assert.rejects(execute({ confirmedUpdate: true }), /quote expired before signing/i);
  assert.equal(calls.refreshes, 0);
  assert.deepEqual(calls.signatures, []);
  assert.deepEqual(calls.posts, []);
});

test("a fresh quote preserving or improving the minimum proceeds without a second confirmation", async t => {
  const { execute, calls } = await setup(t, { walletDelay: 60_001, refreshed: { netAmountOut: "204", minimumAmountOut: "201" } });
  await execute();
  assert.equal(calls.refreshes, 1);
  assert.deepEqual(calls.signatures.map(s => s.typedData.message.witness.output.limit), ["201"]);
  assert.deepEqual(calls.posts, ["0x01"]);
});

test("if a prepared wrap cannot be reused, reapproval does not wrap a second time", async t => {
  const { execute, calls } = await setup(t, { walletDelay: 60_001, refreshed: { netAmountOut: "198", minimumAmountOut: "197" } });
  let reapproval;
  await assert.rejects(execute(), error => {
    reapproval = error.quote;
    return error instanceof SwapQuoteReapprovalRequiredError;
  });
  await assert.rejects(execute({ quote: reapproval, reuseConfirmedWrap: true, reuseConfirmedApproval: true, getWrappedBalance: async () => "0" }), /Previously wrapped funds/);
  assert.equal(calls.wraps, 1);
  assert.equal(calls.approvals, 1);
  assert.deepEqual(calls.signatures, []);
  assert.deepEqual(calls.posts, []);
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

test("a changed minimum in the final signing payload never reaches the wallet or the POST", async t => {
  const { execute, calls } = await setup(t, { preparedMinimum: "197" });
  await assert.rejects(execute(), /prepared swap minimum does not match/);
  assert.equal(calls.signatures.length, 0);
  assert.equal(calls.posts.length, 0);
});

test("a quote aging during preparation or the last wallet context read never reaches signing", async t => {
  for (const timing of [{ prepareDelay: 2 }, { finalWalletDelay: 2 }]) {
    t.mock.timers.reset();
    const { execute, calls } = await setup(t, { initialAge: 59_999, ...timing });
    await assert.rejects(execute(), /prepared quote expired before signing/);
    assert.equal(calls.refreshes, 0, "do not silently refresh and sign a second payload");
    assert.equal(calls.signatures.length, 0);
    assert.equal(calls.posts.length, 0);
  }
});

test("a changed spend in the prepared signature is rejected", async t => {
  const { execute, calls } = await setup(t, { preparedInput: "101" });
  await assert.rejects(execute(), /does not match the reviewed swap/);
  assert.equal(calls.signatures.length, 0);
  assert.equal(calls.posts.length, 0);
});

test("a signed order aging while the journal prepares to send is rejected before POST", async t => {
  const { execute, calls } = await setup(t);
  await assert.rejects(execute({
    submitWithRecovery: async (_order, send) => {
      t.mock.timers.tick(180_000);
      return send();
    },
  }), error => error.code === "ORDER_EXPIRED");
  assert.equal(calls.signatures.length, 1);
  assert.equal(calls.posts.length, 0);
});

// Evaluate the actual generated sign step with only mocked wallets and quote reads.
function generatedSignStep(deps) {
  const source = `async ({ quote, client, request, account, input, assertQuoteValue,
    assertContext, walletClient, isQuoteFresh, SwapQuoteReapprovalRequired }) => {
    ${formatSpotSwapSdkStep("sign")}
    return signature;
  }`;
  const { outputText, diagnostics } = ts.transpileModule(source, { reportDiagnostics: true,
    compilerOptions: { target: ts.ScriptTarget.ES2022 } });
  assert.deepEqual(diagnostics, []);
  return new Function(`return (${outputText.trim().replace(/;$/, "")});`)()({
    request, account, input: {}, assertQuoteValue() {}, isQuoteFresh,
    SwapQuoteReapprovalRequired: SwapQuoteReapprovalRequiredError,
    ...deps,
  });
}

test("generated sign step stops on a lower minimum or an exact prepared quote aging after preparation", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_900_000_000_000 });
  let signatures = 0;
  const walletClient = { signTypedData: async () => { signatures++; } };
  await assert.rejects(generatedSignStep({
    quote: { ...quote(), receivedAt: Date.now() - 60_001 },
    client: { getQuote: async () => ({ ...quote(), minimumAmountOut: "197" }) },
    walletClient,
  }), error => error.previousMinimum === "198" && error.quote.minimumAmountOut === "197");
  const selected = { ...quote(), receivedAt: Date.now() - 59_999 };
  await assert.rejects(generatedSignStep({
    quote: selected,
    client: { prepareSwap: async () => ({ quote: selected }) },
    assertContext: async () => { t.mock.timers.tick(2); },
    walletClient,
  }), /prepared quote expired/);
  assert.equal(signatures, 0);
});

test("generated flow requires a journal guard, and the shared submission step does not POST on expiry", async t => {
  const flow = formatSpotSwapSdkFlow();
  assert.match(flow, /submissionJournal: SubmissionJournal/);
  assert.match(flow, /assertCanSubmit\(scope\)/);
  const swap = formatSpotSwapSdkStep("swap");
  assert.match(swap, /submissionJournal.submitOnce\(scope, prepared.order/);
  t.mock.timers.enable({ apis: ["Date"], now: 1_900_000_000_000 });
  const source = `async ({ input, scope, prepared, SpotError, client }) => {
    const signature = "0xmocked";
    ${swap}
  }`;
  const { outputText } = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } });
  const run = new Function(`return (${outputText.trim().replace(/;$/, "")});`)();
  let sends = 0;
  await assert.rejects(run({
    input: { submissionJournal: { submitOnce: async (_scope, _intent, send) => {
      t.mock.timers.tick(1_000);
      return send();
    } } },
    scope: {},
    prepared: { order: { deadline: String(Date.now() / 1_000 + 1) } },
    SpotError,
    client: { submitSwap() { sends++; } },
  }), error => error.code === "ORDER_EXPIRED");
  assert.equal(sends, 0);
});
