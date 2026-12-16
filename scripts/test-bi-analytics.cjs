/* eslint-disable @typescript-eslint/no-require-imports */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const ts = require("typescript");
const { QueryClient } = require("@tanstack/react-query");

function load(file, mocks) {
  const path = `${process.cwd()}/${file}`;
  const mod = new Module(path, module);
  mod.filename = path;
  mod.paths = module.paths;
  const native = mod.require.bind(mod);
  mod.require = name => mocks[name] ?? native(name);
  mod._compile(ts.transpileModule(fs.readFileSync(path, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, path);
  return mod.exports;
}

test("SDK clients with different analytics policies never share cached instances", async () => {
  const created = [];
  const { spotClientQueryOptions } = load("lib/spot/queries.ts", {
    "@orbs-network/spot-ui": { createClient: async (_partner, _chain, options) => { created.push(options.disableAnalytics); return options; } },
    "../partners/spot": { getSpotSetup: () => undefined },
    "./api": { DEFAULT_SPOT_API_URL: "https://example.test" }, "./order-tokens": {}, "./order-status": {},
  });
  for (const first of [true, false]) {
    const client = new QueryClient();
    const a = await client.fetchQuery(spotClientQueryOptions("external", 56, first));
    const b = await client.fetchQuery(spotClientQueryOptions("external", 56, !first));
    assert.equal(a.disableAnalytics, first);
    assert.equal(b.disableAnalytics, !first);
    assert.notEqual(a, b);
  }
  assert.deepEqual(created, [true, false, false, true]);
});

test("host BI sends only allowlisted funnel data and skips the developer playground", () => {
  const originalWindow = global.window;
  const originalFetch = global.fetch;
  const requests = [];
  global.window = { location: { pathname: "/", origin: "https://app.test" } };
  global.fetch = async (url, options) => { requests.push({ url, body: JSON.parse(options.body) }); return { ok: true }; };
  try {
    const { trackFunnel } = load("lib/funnel-analytics.ts", { "./developer-routes": { isDeveloperPlaygroundPath: path => path === "/dev" || path.startsWith("/dev/") } });
    trackFunnel({ name: "submission_succeeded", product: "advanced", walletAddress: "secret", amount: "100" });
    trackFunnel({ name: "order_filled", module: "SWAP" });
    global.window.location.pathname = "/dev/orders";
    trackFunnel({ name: "submit_requested", module: "SWAP" });
    assert.equal(requests.length, 2);
    assert.equal(requests[0].url, "https://bi.orbs.network/putes/twap-ui-0.8");
    assert.equal(requests[0].body.eventName, "host.funnel.submission_succeeded");
    assert.equal(requests[1].body.eventName, "host.funnel.order_filled");
    assert.equal(requests[0].body.product, "advanced");
    assert.equal(requests[1].body.module, "SWAP");
    assert.equal(requests[1].body.product, undefined);
    assert.equal(requests[0].body.sessionId, requests[1].body.sessionId);
    assert.equal(requests[0].body.walletAddress, undefined);
    assert.equal(requests[0].body.amount, undefined);
  } finally {
    global.window = originalWindow;
    global.fetch = originalFetch;
  }
});
