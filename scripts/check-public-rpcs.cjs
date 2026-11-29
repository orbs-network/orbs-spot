/* eslint-disable @typescript-eslint/no-require-imports */
// Read the app's actual chain definitions without compiling the Next.js app.
const fs = require("node:fs");
const ts = require("typescript");
require.extensions[".ts"] = (module, file) => module._compile(ts.transpileModule(fs.readFileSync(file, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText, file);
const { SPOT_CHAINS } = require("../lib/consts.ts");
const { decodeFunctionResult, encodeFunctionData, multicall3Abi, zeroAddress } = require("viem");

const origin = "https://example.com";
const timeout = () => AbortSignal.timeout(10_000);
async function check(chain, endpoint) {
  const rpc = async (method, params) => {
    const response = await fetch(endpoint, { method: "POST", headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: timeout() });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const body = await response.json();
    if (body.error || !body.result) throw new Error("RPC returned an error");
    return body.result;
  };
  try {
    const preflight = await fetch(endpoint, { method: "OPTIONS", headers: { Origin: origin, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type" }, signal: timeout() });
    const cors = preflight.headers.get("access-control-allow-origin");
    if (!preflight.ok || (cors !== "*" && cors !== origin)) throw new Error("Browser CORS preflight failed");
    const id = await rpc("eth_chainId", []);
    if (BigInt(id) !== BigInt(chain.id)) throw new Error("Wrong chain ID");
    const multicall = chain.contracts?.multicall3?.address;
    if (!multicall) throw new Error("Multicall3 address missing");
    const callData = encodeFunctionData({ abi: multicall3Abi, functionName: "getEthBalance", args: [zeroAddress] });
    const data = encodeFunctionData({ abi: multicall3Abi, functionName: "aggregate3", args: [Array.from({ length: 40 }, () => ({ target: multicall, allowFailure: true, callData }))] });
    const raw = await rpc("eth_call", [{ to: multicall, data }, "latest"]);
    const results = decodeFunctionResult({ abi: multicall3Abi, functionName: "aggregate3", data: raw });
    if (results.length !== 40 || results.some(result => !result.success)) throw new Error("40-call multicall failed");
    return { name: chain.name, endpoint, ok: true };
  } catch (error) {
    return { name: chain.name, endpoint, ok: false, error: error instanceof Error ? error.message : "Unknown failure" };
  }
}

(async () => {
  const results = [];
  const endpoints = SPOT_CHAINS.flatMap(chain => chain.rpcUrls.default.http.map(endpoint => ({ chain, endpoint })));
  for (let i = 0; i < endpoints.length; i += 4) results.push(...await Promise.all(endpoints.slice(i, i + 4).map(({ chain, endpoint }) => check(chain, endpoint))));
  for (const result of results) console.log(`${result.ok ? "OK" : "FAIL"} ${result.name} (${result.endpoint})${result.error ? `: ${result.error}` : ""}`);
  if (results.some(result => !result.ok)) process.exitCode = 1;
})().catch(error => { console.error(error); process.exitCode = 1; });
