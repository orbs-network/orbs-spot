/* eslint-disable @typescript-eslint/no-require-imports */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const ts = require("typescript");

function load(file, mocks = {}) {
  const path = `${process.cwd()}/${file}`;
  const mod = new Module(path, module);
  mod.filename = path;
  mod.paths = module.paths;
  const native = mod.require.bind(mod);
  mod.require = name => mocks[name] ?? native(name);
  mod._compile(ts.transpileModule(fs.readFileSync(path, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2017, esModuleInterop: true } }).outputText, path);
  return mod.exports;
}
const currencies = Array.from({ length: 60 }, (_, index) => ({ address: `0x${(index + 1).toString(16).padStart(40, "0")}`, name: `Token ${index + 1}`, symbol: `TK${index + 1}`, decimals: 18, logoUrl: "" }));

test("the catalog remains complete while selector results are capped at 40", async () => {
  const { getCurrencies } = load("lib/get-currencies.ts", {
    axios: { __esModule: true, default: { get: async () => ({ data: { tokens: currencies } }) } },
    "./additional-chain-tokens": { ADDITIONAL_CHAIN_TOKENS: {} },
    "./wrapped-currencies": { wCurrencies: {} },
    "./consts": { robinhoodChain: { id: 4663 }, SUPPORTED_CHAINS: [] },
    "./token-list": { mergeTokenLists: list => list, parseTokenList: list => list },
    "./utils": { getNativeTokenLogoUrl: () => "", sortByBaseAssets: list => list },
  });
  const catalog = await getCurrencies(56);
  assert.equal(catalog.length, 60);
  const { useCurrencies } = selector(catalog, 56);
  assert.equal(useCurrencies().currencies.length, 40);
  assert.deepEqual(useCurrencies("Token 55").currencies.map(item => item.name), ["Token 55"]);
});

test("CoinGecko logos prefer large for selected tokens and standard for list rows, then the original", () => {
  const { getTokenLogoSources, getTokenLogoScale } = load("lib/token-logos.ts");
  const logoUrl = "https://assets.coingecko.com/coins/images/51281/thumb/GDN_USDG_Token_200x200.png?1730484111";
  const large = logoUrl.replace("/thumb/", "/large/");
  const standard = logoUrl.replace("/thumb/", "/standard/");
  assert.deepEqual(getTokenLogoSources({ logoUrl }), [large, logoUrl]);
  assert.deepEqual(getTokenLogoSources({ logoUrl, size: "standard" }), [standard, logoUrl]);
  assert.deepEqual(getTokenLogoSources({ logoUrl: large }), [large]);
  assert.equal(getTokenLogoScale("https://assets.coingecko.com/coins/images/39713/standard/WETH.PNG"), 1.5);
  const other = logoUrl.replace("assets.coingecko.com", "example.org");
  assert.deepEqual(getTokenLogoSources({ logoUrl: other }), [other]);
});

function selector(catalog, chainId) {
  return load("lib/hooks/use-currencies.ts", {
    react: { useMemo: fn => fn() },
    wagmi: { useConnection: () => ({ chainId }), useReadContracts: () => ({ data: undefined, isPending: false }) },
    "../utils": { getTokenKey: value => value.toLowerCase(), isNativeAddress: address => address === "0x" + "0".repeat(40), sortTokens: list => list,
      filterCurrencies: (list, query) => list.filter(item => item.address === query[0] || item.name.toLowerCase().includes(query[0].toLowerCase())) },
    "../token-list": { MAX_DEFAULT_TOKENS: 40, prioritizeSelectorTokens: list => list },
    "./use-currencies-query": { useCurrenciesQuery: () => ({ data: catalog, isError: false, isLoading: false }) },
    "./use-balances": { useBalances: () => ({ data: {} }) },
    "./use-data-chain-id": { useDataChainId: () => chainId },
  });
}

test("Polygon lists native POL once and resolves the system address to native POL", () => {
  const native = { address: "0x" + "0".repeat(40), name: "POL" };
  const alias = { address: "0x" + "0".repeat(36) + "1010", name: "POL", imported: true };
  const wrapped = { address: "0x0d500B1d8E8eF31E21C99d1Db9A6444d3ADf1270", name: "Wrapped Polygon" };
  const catalog = [native, alias, wrapped];
  const { useCurrencies } = selector(catalog, 137);
  assert.deepEqual(useCurrencies().currencies, [native, wrapped]);
  assert.deepEqual(useCurrencies("POL").currencies, [native, wrapped]);
  assert.deepEqual(useCurrencies(alias.address).currencies, [native]);
  assert.deepEqual(selector(catalog, 56).useCurrencies().currencies, catalog);
});
