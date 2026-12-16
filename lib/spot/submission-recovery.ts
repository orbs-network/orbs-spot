import { SpotError, type Order, type SpotClient, type Token } from "@orbs-network/spot-ui";
import { keccak256, toHex } from "viem";
import { DEFAULT_SPOT_API_URL, DEV_SPOT_API_URL, PROD_V1_SPOT_API_URL } from "./api.ts";

type PreparedOrder = Parameters<SpotClient["submitOrder"]>[0];
export type SubmissionScope = { account: string; chainId: number; partner: string; apiUrl: string };
export type SubmissionKind = "swap" | "advanced";
export type PendingSubmission = SubmissionScope & {
  fingerprint: string; kind: SubmissionKind; createdAt: number; deadline: number;
  tokens?: { input: Token; output: Token };
};
export type SubmitWithRecovery = (order: PreparedOrder, send: () => Promise<Order>, onAccepted?: (order: Order) => void) => Promise<Order>;

const prefix = "orbs-spot-pending-order-v1:";
const knownApiUrls = new Set([DEFAULT_SPOT_API_URL, DEV_SPOT_API_URL, PROD_V1_SPOT_API_URL]);
const empty: readonly PendingSubmission[] = [];
const listeners = new Set<() => void>();
const sending = new Set<string>();
let snapshot: readonly PendingSubmission[] = empty;
let serialized = "[]";

function normalize(value: unknown): unknown {
  if (typeof value === "bigint" || (typeof value === "number" && Number.isSafeInteger(value))) return String(value);
  if (typeof value === "string" && /^0x[\da-f]*$/i.test(value)) return value.toLowerCase();
  if (typeof value === "string" && /^\d+$/.test(value)) return BigInt(value).toString();
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).filter(([, field]) => field !== undefined)
      .sort(([a], [b]) => a.localeCompare(b, "en")).map(([key, field]) => [key, normalize(field)]));
  }
  return value;
}

function fingerprint(order: PreparedOrder): string {
  return keccak256(toHex(JSON.stringify(normalize(order))));
}

const sameScope = (a: SubmissionScope, b: SubmissionScope) =>
  a.account.toLowerCase() === b.account.toLowerCase() && a.chainId === b.chainId &&
  a.partner === b.partner && a.apiUrl === b.apiUrl;

function parseEntry(value: unknown): PendingSubmission | undefined {
  if (!value || typeof value !== "object") return;
  const entry = value as PendingSubmission;
  if (typeof entry.account !== "string" || !/^0x[\da-f]{40}$/i.test(entry.account) ||
      typeof entry.fingerprint !== "string" || !/^0x[\da-f]{64}$/i.test(entry.fingerprint) ||
      !Number.isSafeInteger(entry.chainId) || entry.chainId <= 0 || !knownApiUrls.has(entry.apiUrl) ||
      typeof entry.partner !== "string" || !entry.partner || entry.partner.length > 150 ||
      (entry.kind !== "swap" && entry.kind !== "advanced") ||
      !Number.isSafeInteger(entry.createdAt) || !Number.isSafeInteger(entry.deadline) ||
      entry.createdAt <= 0 || entry.deadline <= 0) return;
  const validToken = (token: Token | undefined) => token && typeof token.address === "string" &&
    typeof token.symbol === "string" && Number.isInteger(token.decimals) && token.decimals >= 0 &&
    token.decimals <= 255 && (token.logoUrl === undefined || typeof token.logoUrl === "string");
  if (entry.tokens && (!validToken(entry.tokens.input) || !validToken(entry.tokens.output))) return;
  return entry;
}

function read(storage: Storage): PendingSubmission[] {
  const entries: PendingSubmission[] = [];
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index);
    if (!key?.startsWith(prefix)) continue;
    const raw = storage.getItem(key);
    if (!raw) continue;
    try {
      const entry = parseEntry(JSON.parse(raw));
      if (entry && key === storageKey(entry)) entries.push(entry);
    } catch { /* Ignore malformed entries. */ }
  }
  return entries.sort((a, b) => b.createdAt - a.createdAt || a.fingerprint.localeCompare(b.fingerprint));
}

function storageKey(entry: PendingSubmission): string {
  return prefix + JSON.stringify([entry.account.toLowerCase(), entry.chainId, entry.partner, entry.apiUrl, entry.fingerprint]);
}

export function refreshPendingSubmissions() {
  let next: PendingSubmission[];
  try { next = read(window.localStorage); } catch { return; }
  const updated = JSON.stringify(next);
  if (updated === serialized) return;
  serialized = updated;
  snapshot = next;
  listeners.forEach(listener => listener());
}

export function subscribePendingSubmissions(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) window.addEventListener("storage", refreshPendingSubmissions);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener("storage", refreshPendingSubmissions);
  };
}

export const getPendingSubmissions = () => snapshot;
export const getServerPendingSubmissions = () => empty;
export const isSubmittingPendingOrder = (entry: PendingSubmission) => sending.has(storageKey(entry));

export function assertSubmissionCanStart(scope: SubmissionScope) {
  let entries: PendingSubmission[];
  try { entries = read(window.localStorage); }
  catch { throw new Error("Order recovery storage is unavailable. Enable site storage before submitting."); }
  if (entries.some(entry => sameScope(entry, scope))) {
    throw new Error("An earlier submission is still being checked.");
  }
}

export function dismissPendingSubmission(entry: PendingSubmission) {
  window.localStorage.removeItem(storageKey(entry));
  refreshPendingSubmissions();
}

function clearAfterAcceptance(entry: PendingSubmission) {
  try { dismissPendingSubmission(entry); } catch { /* A storage error cannot undo acceptance. */ }
}

/** Persist only a fingerprint and its query scope. Never store the signature or replay the POST. */
export function createRecoverableSubmit(scope: SubmissionScope, kind: SubmissionKind, tokens?: PendingSubmission["tokens"]): SubmitWithRecovery {
  return async (order, send, onAccepted) => {
    assertSubmissionCanStart(scope);
    const entry: PendingSubmission = {
      ...scope, account: scope.account.toLowerCase(), kind, fingerprint: fingerprint(order),
      createdAt: Date.now(), deadline: Number(order.deadline) * 1000, tokens,
    };
    if (!parseEntry(entry)) throw new Error("Invalid order recovery details. The order was not submitted.");
    const key = storageKey(entry);
    try { window.localStorage.setItem(key, JSON.stringify(entry)); }
    catch { throw new Error("Could not save order recovery information. The order was not submitted."); }
    sending.add(key);
    refreshPendingSubmissions();
    try {
      let accepted: Order;
      try {
        accepted = await send();
        if (!matchesPendingOrder(entry, accepted)) throw new Error("The submission response did not match the original order.");
      } catch (error) {
        // A service rejection or preflight error needs no history reconciliation.
        if (error instanceof SpotError && (["ORDER_EXPIRED", "PREPARED_ORDER_MISMATCH", "INVALID_ARGUMENT"].includes(error.code) ||
          (error.code === "SUBMISSION_FAILED" && error.status !== undefined && error.status < 500 && error.status !== 408))) {
          clearAfterAcceptance(entry);
          throw error;
        }
        throw new SubmissionUnconfirmedError(error);
      }
      try {
        onAccepted?.(accepted);
        clearAfterAcceptance(entry);
      } catch {
        // Acceptance is known. Keep the journal if the local handoff failed.
      }
      return accepted;
    } finally {
      sending.delete(key);
      listeners.forEach(listener => listener());
    }
  };
}

export class SubmissionUnconfirmedError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause ?? "Order submission failed."), { cause });
    this.name = "SubmissionUnconfirmedError";
  }
}

export async function findPendingOrder(entry: PendingSubmission, client: Pick<SpotClient, "apiUrl" | "chainId" | "partner" | "getOrders">): Promise<Order | undefined> {
  if (!sameScope(entry, { apiUrl: client.apiUrl, chainId: client.chainId, partner: client.partner, account: entry.account })) throw new Error("Recovery client does not match the original submission.");
  const { orders } = await client.getOrders({
    account: entry.account, legacyOrders: false, getv1orders: false, rejectInvalidOrders: true,
    signal: AbortSignal.timeout(15_000),
  });
  return orders.find(order => matchesPendingOrder(entry, order));
}

function matchesPendingOrder(entry: PendingSubmission, order: Order): boolean {
  return order.version === 2 && order.chainId === entry.chainId && order.maker.toLowerCase() === entry.account &&
    "order" in order.rawOrder && fingerprint(order.rawOrder.order) === entry.fingerprint;
}
