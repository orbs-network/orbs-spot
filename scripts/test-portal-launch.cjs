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

test("a returning Portal launch keeps its deployment ID while the builder and trading ID change", async t => {
  const original = process.env;
  t.after(() => { process.env = original; });
  process.env = { APP_NAME: "Example", APP_ID: "exampleApp", NEXT_PLATFORM: "example1", NEXT_PARTNER: "launch", NEXT_PUBLIC_DEVELOPER_TOOLS: "false" };
  const { getAppConfig } = load("lib/partners/config.ts", {
    "./orbs": load("lib/partners/orbs.ts", {}),
    "./palette": load("lib/partners/palette.ts", {}),
  });
  const identity = load("lib/partners/spot.ts", {});
  const api = load("lib/spot/api.ts", {});
  assert.equal(api.getSpotApiUrl(new URLSearchParams("debug=true&api=dev")), api.DEFAULT_SPOT_API_URL);
  const history = [];
  const { spotClientQueryOptions, spotOrdersQueryOptions } = load("lib/spot/queries.ts", {
    "../partners/spot": identity, "./api": api, "./order-status": load("lib/spot/order-status.ts", {}),
    "./order-tokens": { getOrderTokens: () => [], orderTokensQueryOptions: () => ({ queryKey: ["tokens"], queryFn: () => [] }), withOrderTokens: orders => orders },
    "@orbs-network/spot-ui": {
      createClient: (partner, chainId, { platform }) => ({ partner, chainId, platform }),
      getOrders: async ({ exchange, platform }) => { history.push({ exchange, platform }); return []; },
    },
  });
  const cache = new QueryClient();
  t.after(() => cache.clear());
  for (const [id, name] of [["example1", "   "], ["exampleDex2", "Étoile & 星  Labs"]]) {
    process.env.NEXT_PLATFORM = id;
    process.env.APP_BUILDER_NAME = name;
    const app = getAppConfig();
    assert.equal(app.id, "exampleApp");
    assert.equal(app.brand.builderName, name.trim() || undefined);
    const partner = identity.getActiveSpotPartner();
    assert.deepEqual(await cache.fetchQuery(spotClientQueryOptions(partner, 56)), { partner: "launch", chainId: 56, platform: id });
    await cache.fetchQuery(spotOrdersQueryOptions(partner, "0x0000000000000000000000000000000000000001", cache));
    assert.deepEqual(history.at(-1), { exchange: "launch", platform: id });
  }
});
