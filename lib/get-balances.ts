import { getPublicClient } from "./get-public-client";
import { assertRpcChain } from "./rpc-url";
import { readBalances } from "./read-balances";
import type { Balances } from "./types";
export { MAX_BALANCE_TOKENS } from "./balance-config";

export async function getBalances(chainId: number, address: string, tokens: string[], blockNumber?: bigint): Promise<Balances> {
  await assertRpcChain(chainId);
  const client = getPublicClient(chainId);
  if (blockNumber !== undefined) {
    const head = await client.getBlockNumber({ cacheTime: 0 });
    if (blockNumber > head || head - blockNumber > BigInt(2048)) throw new Error("Balance block is outside the recent chain history");
  }
  return readBalances(client, address, tokens, blockNumber);
}
