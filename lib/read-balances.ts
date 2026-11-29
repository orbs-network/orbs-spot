import { erc20Abi, getAddress, isAddress, zeroAddress, type PublicClient } from "viem";
import { MAX_BALANCE_TOKENS } from "./balance-config";
import { getTokenKey, isNativeAddress, uniqueTokenAddresses } from "./utils";
import type { Balances } from "./types";
import { getRpcRateLimit } from "./rpc-rate-limit-error";

const MULTICALL_BATCH_SIZE = 100;
// Viem's 1 KiB default splits a 40-token list into multiple calls. 4 KiB
// accommodates the default list while retaining a bound for larger imports.
const MULTICALL_CALLDATA_BATCH_SIZE = 4096;

export async function readBalances(client: Pick<PublicClient, "multicall" | "getBalance">, address: string, tokens: string[], blockNumber?: bigint): Promise<Balances> {
  if (!isAddress(address)) throw new Error("Invalid wallet address");
  const normalizedTokens = uniqueTokenAddresses(tokens);
  if (normalizedTokens.length > MAX_BALANCE_TOKENS) {
    throw new Error(`Too many tokens requested. Max is ${MAX_BALANCE_TOKENS}`);
  }
  const account = getAddress(address);
  const erc20Tokens = normalizedTokens
    .filter((token) => !isNativeAddress(token) && isAddress(token))
    .map((token) => getAddress(token));
  const result: Balances = {};

  const batches = Array.from({ length: Math.ceil(erc20Tokens.length / MULTICALL_BATCH_SIZE) }, (_, index) =>
    erc20Tokens.slice(index * MULTICALL_BATCH_SIZE, (index + 1) * MULTICALL_BATCH_SIZE),
  );
  const tokenReads = batches.map(async (batch) => {
    const balances = await client.multicall({
      allowFailure: true,
      batchSize: MULTICALL_CALLDATA_BATCH_SIZE,
      ...(blockNumber !== undefined ? { blockNumber } : {}),
      contracts: batch.map((token) => ({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [account] })),
    });
    batch.forEach((token, index) => {
      const balance = balances[index];
      if (balance?.status === "failure") {
        const limited = getRpcRateLimit(balance.error);
        if (limited) throw limited;
      }
      if (balance?.status === "success") result[getTokenKey(token)] = balance.result.toString();
    });
  });
  const nativeRead = normalizedTokens.some(isNativeAddress)
    ? client.getBalance({ address: account, ...(blockNumber !== undefined ? { blockNumber } : {}) }).then(balance => { result[zeroAddress] = balance.toString(); })
    : Promise.resolve();
  await Promise.all([...tokenReads, nativeRead]);
  return result;
}
