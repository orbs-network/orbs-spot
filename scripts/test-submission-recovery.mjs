import assert from "node:assert/strict";
import { test } from "node:test";
import { createClient, OrderVariant, SpotError } from "@orbs-network/spot-ui";
import {
  assertSubmissionCanStart, createRecoverableSubmit, findPendingOrder,
  dismissPendingSubmission, getPendingSubmissions, SubmissionUnconfirmedError,
} from "../lib/spot/submission-recovery.ts";
import { DEFAULT_SPOT_API_URL } from "../lib/spot/api.ts";

const account = "0x" + "a".repeat(40);
const scope = { account, chainId: 56, partner: "external", apiUrl: DEFAULT_SPOT_API_URL };
const message = {
  nonce: "123", deadline: "1900000000",
  witness: { swapper: account, chainid: 56, output: { limit: "1", triggerUpper: "2" } },
};
const normalizedMessage = {
  witness: { output: { triggerUpper: 2, limit: "1" }, chainid: "56", swapper: account.toUpperCase().replace("0X", "0x") },
  deadline: 1900000000, nonce: 123n,
};
const accepted = { id: "accepted", version: 2, chainId: 56, maker: account, rawOrder: { order: normalizedMessage } };

function setup(t, failWrite = false) {
  const entries = new Map();
  t.mock.method(globalThis, "fetch", () => { throw new Error("Unexpected live fetch"); });
  const originalWindow = globalThis.window;
  globalThis.window = { localStorage: {
    get length() { return entries.size; },
    key(index) { return [...entries.keys()][index]; },
    getItem(key) { return entries.get(key) ?? null; },
    setItem(key, value) { if (failWrite) throw new Error("Quota"); entries.set(key, value); },
    removeItem(key) { entries.delete(key); },
  } };
  t.after(() => { globalThis.window = originalWindow; });
  return entries;
}

for (const kind of ["swap", "advanced"]) {
  test(`${kind}: persist before POST; lost response survives reload without replay or approximate matching`, async t => {
    const entries = setup(t);
    let posts = 0;
    await assert.rejects(createRecoverableSubmit(scope, kind)(message, async () => {
      assert.equal(getPendingSubmissions().length, 1);
      assert.doesNotMatch([...entries.values()][0], /signature|witness|triggerUpper/);
      posts++;
      throw new TypeError("Connection lost after simulated server acceptance");
    }), SubmissionUnconfirmedError);
    // A fresh module stands in for a page reload with the same local storage.
    const reloaded = await import(`../lib/spot/submission-recovery.ts?reload=${kind}`);
    reloaded.refreshPendingSubmissions();
    const [entry] = reloaded.getPendingSubmissions();
    assert.equal(entry.kind, kind);
    assert.throws(() => assertSubmissionCanStart(scope), /earlier submission/);
    assert.doesNotThrow(() => assertSubmissionCanStart({ ...scope, chainId: 137 }));
    let history = [{ ...accepted, rawOrder: { order: { ...message, nonce: "124" } } }];
    const client = { ...scope, getOrders: async params => {
      assert.equal(params.account, account);
      assert.equal(params.legacyOrders, false);
      assert.equal(params.getv1orders, false);
      assert.equal(params.rejectInvalidOrders, true);
      return { orders: history };
    } };
    assert.equal(await findPendingOrder(entry, client), undefined);
    assert.equal(entries.size, 1);
    history = [accepted];
    assert.equal(await findPendingOrder(entry, client), accepted);
    await assert.rejects(findPendingOrder(entry, { ...client, chainId: 137 }), /does not match/);
    dismissPendingSubmission(entry);
    assert.equal(entries.size, 0);
    assert.equal(posts, 1);
  });
}

test("verified acceptance clears recovery only after recording the order", async t => {
  const entries = setup(t);
  const result = await createRecoverableSubmit(scope, "swap")(message, async () => accepted, order => {
    assert.equal(order, accepted);
    assert.equal(entries.size, 1);
  });
  assert.equal(result, accepted);
  assert.equal(entries.size, 0);
});

test("a mismatched acceptance leaves recovery pending", async t => {
  const entries = setup(t);
  await assert.rejects(createRecoverableSubmit(scope, "swap")(message, async () => ({ ...accepted, chainId: 137 })), SubmissionUnconfirmedError);
  assert.equal(entries.size, 1);
});

test("definitive SDK preflight rejection clears recovery; failed storage prevents any POST", async t => {
  const entries = setup(t);
  await assert.rejects(createRecoverableSubmit(scope, "advanced")(message, async () => {
    throw new SpotError("ORDER_EXPIRED", "Expired before POST");
  }), /Expired before POST/);
  assert.equal(entries.size, 0);
  globalThis.window.localStorage.setItem = () => { throw new Error("Quota"); };
  let posts = 0;
  await assert.rejects(createRecoverableSubmit(scope, "advanced")(message, async () => { posts++; return accepted; }), /was not submitted/);
  assert.equal(posts, 0);
});

test("order creation rejection shows the service error and allows another attempt", async t => {
  const entries = setup(t);
  const rejection = new SpotError("SUBMISSION_FAILED", "Invalid setup ID", { status: 400 });
  await assert.rejects(createRecoverableSubmit(scope, "advanced")(message, async () => {
    throw rejection;
  }), error => error === rejection);
  assert.equal(entries.size, 0);
  assert.doesNotThrow(() => assertSubmissionCanStart(scope));
});

test("a failed local handoff does not downgrade a verified server acceptance", async t => {
  const entries = setup(t);
  assert.equal(await createRecoverableSubmit(scope, "swap")(message, async () => accepted, () => {
    throw new Error("Local activity failed");
  }), accepted);
  assert.equal(entries.size, 1);
});

test("Spot UI 2.2.14 history preserves the exact original messages for swaps and advanced orders", async t => {
  setup(t);
  const hash = "0x" + "1".repeat(64);
  const addr = "0x" + "2".repeat(40);
  const now = Math.floor(Date.now() / 1000);
  const deadline = String(now + 180);
  const base = {
    permitted: { token: addr, amount: "10" }, spender: addr, nonce: "123", deadline,
    witness: { reactor: addr, executor: addr, exchange: { adapter: addr, ref: addr, share: 0, data: "0x" },
      swapper: account, nonce: "123", start: String(now), deadline, chainid: 56,
      exclusivity: 0, epoch: 0, slippage: 50, freshness: 0,
      input: { token: addr, amount: "10", maxAmount: "10" },
      output: { token: addr, limit: "20", recipient: account },
    },
  };
  let rows = [];
  t.mock.method(globalThis, "fetch", async url => {
    const request = new URL(url);
    if (new URL(url).pathname === "/orbs-network/spot/master/config.json") return Response.json({ "*": { feeBps: 25 } });
    if (request.pathname === "/config") return Response.json({
      domain: { chainId: 56, verifyingContract: addr }, primaryType: "Order", types: {}, order: base,
    });
    assert.equal(request.origin, scope.apiUrl);
    assert.equal(request.pathname, "/orders");
    assert.equal(request.searchParams.get("swapper"), account);
    assert.equal(request.searchParams.get("chainId"), "56");
    assert.equal(request.searchParams.get("exchange"), "external");
    return Response.json({ orders: rows });
  });
  const client = await createClient(scope.partner, scope.chainId, { disableAnalytics: true, apiUrl: scope.apiUrl });
  for (const kind of ["swap", "advanced"]) {
    const prepared = structuredClone(base);
    if (kind === "advanced") prepared.witness.epoch = 90;
    const other = structuredClone(prepared);
    other.nonce = other.witness.nonce = "124";
    const row = order => ({ hash, order, signature: "0x12", timestamp: new Date().toISOString(),
      metadata: { expectedChunks: 1, status: "pending", repermitDigest: hash } });
    await assert.rejects(createRecoverableSubmit(scope, kind)(prepared, async () => { throw new Error("Lost response"); }));
    const [entry] = getPendingSubmissions();
    rows = [{ ...row(other), hash: "0x" + "3".repeat(64) }];
    assert.equal(await findPendingOrder(entry, client), undefined);
    rows.push(row(prepared));
    const found = await findPendingOrder(entry, client);
    assert.equal(found?.type, kind === "swap" ? OrderVariant.SWAP : OrderVariant.LIMIT);
    assert.deepEqual(found?.rawOrder.order, prepared);
    dismissPendingSubmission(entry);
  }
});
