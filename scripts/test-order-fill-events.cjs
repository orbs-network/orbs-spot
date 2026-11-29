/* eslint-disable @typescript-eslint/no-require-imports */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const ts = require("typescript");

function load(file, mocks) {
  const path = `${process.cwd()}/${file}`;
  const mod = new Module(path, module);
  mod.filename = path;
  mod.paths = module.paths;
  const native = mod.require.bind(mod);
  mod.require = name => mocks[name] ?? native(name);
  mod._compile(ts.transpileModule(fs.readFileSync(path, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2017 } }).outputText, path);
  return mod.exports;
}

const sdk = { OrderStatus: { Open: "OPEN", Completed: "COMPLETED" }, OrderVariant: { SWAP: "swap" } };
const { getOrderFillEvents } = load("lib/spot/fill-events.ts", { "@orbs-network/spot-ui": sdk });
const makeOrder = (patch = {}) => ({ chainId: 56, historyKey: "order-1", id: "order-1", maker: "0xabc", type: "limit",
  srcTokenAddress: "0x1111111111111111111111111111111111111111", dstTokenAddress: "0x2222222222222222222222222222222222222222",
  status: "OPEN", createdAt: 100_000, srcAmountFilled: "0", dstAmountFilled: "0", fills: [], ...patch });
const fill = { txHash: `0x${"ab".repeat(32)}`, timestamp: 101_000 };

test("newly indexed orders that already filled produce a refresh and completed notification", () => {
  const order = makeOrder({ status: "COMPLETED", srcAmountFilled: "10", dstAmountFilled: "20", fills: [fill] });
  assert.deepEqual(getOrderFillEvents([], [order], 100_000), [{ order, completed: true, fillChanged: true, hashes: [fill.txHash] }]);
});

test("old historical fills are not replayed and partial fills do not notify", () => {
  const historic = makeOrder({ createdAt: 1, status: "COMPLETED", fills: [{ ...fill, timestamp: 1 }] });
  assert.deepEqual(getOrderFillEvents([], [historic], 200_000), []);
  const before = makeOrder();
  const after = makeOrder({ srcAmountFilled: "2", dstAmountFilled: "3", fills: [fill] });
  assert.deepEqual(getOrderFillEvents([before], [after], 100_000), [{ order: after, completed: false, fillChanged: true, hashes: [fill.txHash] }]);
});

test("completed swaps do not create advanced-order notifications and repeated results do not re-notify", () => {
  const before = makeOrder({ type: "swap" });
  const after = makeOrder({ type: "swap", status: "COMPLETED", srcAmountFilled: "2", dstAmountFilled: "3", fills: [fill] });
  assert.equal(getOrderFillEvents([before], [after], 100_000)[0].completed, false);
  assert.deepEqual(getOrderFillEvents([after], [after], 100_000), []);
});

test("a completion status arriving after the last fill still notifies", () => {
  const before = makeOrder({ srcAmountFilled: "10", dstAmountFilled: "20", fills: [fill] });
  const after = { ...before, status: "COMPLETED" };
  assert.deepEqual(getOrderFillEvents([before], [after], 100_000), [{ order: after, completed: true, fillChanged: false, hashes: [] }]);
});

test("submission and history observations share one order-filled toast", () => {
  const calls = [];
  const { notifyOrderFilled } = load("lib/spot/fill-notifications.ts", {
    sonner: { toast: { success: (...args) => calls.push(args) } },
    "@/components/ui/order-fill-toast-details": { OrderFillToastDetails: () => null },
    "@/components/ui/order-fill-toast.module.css": { default: { toast: "toast" } },
    "@/lib/utils": { makeEllipsisAddress: value => `${value.slice(0, 6)}…${value.slice(-5)}` },
    "@/lib/funnel-analytics": { trackFunnel: () => {} },
  });
  const order = makeOrder({ status: "COMPLETED", inputToken: { symbol: "ETH" }, outputToken: { symbol: "USDC" }, fills: [fill] });
  notifyOrderFilled(order, "https://example.com");
  notifyOrderFilled(order, "https://example.com");
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "Order filled");
  const details = calls[0][1].description.props;
  assert.equal(details.input.token.symbol, "ETH");
  assert.equal(details.output.token.symbol, "USDC");
  assert.equal(details.input.token.address, order.srcTokenAddress);
  assert.equal(details.output.token.chainId, order.chainId);
  assert.equal(details.transactions[0].hash, fill.txHash);
  notifyOrderFilled(makeOrder({ historyKey: "order-2", status: "COMPLETED" }), "https://example.com");
  assert.equal(calls[1][1].description.props.input.token.symbol, "0x1111…11111");
  assert.equal(calls[1][1].description.props.output.token.symbol, "0x2222…22222");
});
