import { OrderStatus, OrderVariant, type Order } from "@orbs-network/spot-ui";

export type OrderFillEvent = { order: Order; completed: boolean; fillChanged: boolean; hashes: string[] };

/** Compare one successful history snapshot with the previous one. */
export function getOrderFillEvents(previous: Order[], current: Order[], startedAt: number): OrderFillEvent[] {
  const byKey = new Map(previous.map(order => [`${order.chainId}:${order.historyKey}`, order]));
  const events: OrderFillEvent[] = [];
  for (const order of current) {
    const old = byKey.get(`${order.chainId}:${order.historyKey}`);
    // A newly indexed order may already have filled. Ignore older history when
    // the monitor first establishes its baseline.
    const fresh = !old && order.fills.length > 0 &&
      (order.createdAt >= startedAt - 60_000 || order.fills.some(fill => fill.timestamp >= startedAt - 60_000));
    if (!old && !fresh) continue;
    const completed = order.type !== OrderVariant.SWAP && order.status === OrderStatus.Completed && old?.status !== OrderStatus.Completed;
    const fillChanged = Boolean(fresh || order.srcAmountFilled !== old?.srcAmountFilled || order.dstAmountFilled !== old?.dstAmountFilled);
    if (!completed && !fillChanged) continue;
    const oldHashes = new Set(old?.fills.map(fill => fill.txHash.toLowerCase()) ?? []);
    const newFills = order.fills.filter(fill => !oldHashes.has(fill.txHash.toLowerCase()));
    // Every fill at the latest timestamp is checked; block order can differ
    // when two transactions share a timestamp.
    const latest = newFills.reduce((time, fill) => Math.max(time, fill.timestamp), 0);
    const hashes = newFills.filter(fill => fill.timestamp === latest).map(fill => fill.txHash);
    events.push({ order, completed, fillChanged, hashes });
  }
  return events;
}
