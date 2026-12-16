import { isDeveloperPlaygroundPath } from "./developer-routes";

/** Host events contain no wallet addresses, token amounts, or signed data. */
export type FunnelEvent = {
  name: "submit_requested" | "wallet_step_requested" | "submission_succeeded" | "submission_failed" | "submission_unconfirmed" | "order_filled" | "settlement_failed" | "settlement_unconfirmed";
  step?: "wrap" | "approve" | "sign";
} & ({ module: "SWAP" } | { product: "advanced" });

const BI_ENDPOINT = "https://bi.orbs.network/putes/twap-ui-0.8";
let sessionId: string | undefined;
let sink: ((event: FunnelEvent) => void) | undefined;
const uniqueId = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`;

/** Allows the host to replace the default transport, for example in tests. */
export function configureFunnelAnalytics(next?: (event: FunnelEvent) => void) { sink = next; }

function sendToBi(event: FunnelEvent) {
  if (typeof window === "undefined" || isDeveloperPlaygroundPath(window.location.pathname)) return;
  sessionId ??= `host_${uniqueId()}`;
  const payload = {
    _id: `host_${uniqueId()}`,
    sessionId,
    eventName: `host.funnel.${event.name}`,
    eventTimestampMillis: Date.now(),
    origin: window.location.origin,
    ...("module" in event ? { module: event.module } : { product: event.product }),
    ...(event.step ? { step: event.step } : {}),
  };
  void fetch(BI_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(payload),
    keepalive: true,
    signal: AbortSignal.timeout(5_000),
  }).catch(() => undefined);
}

export function trackFunnel(event: FunnelEvent) {
  try {
    const safeEvent: FunnelEvent = {
      name: event.name,
      ...("module" in event ? { module: event.module } : { product: event.product }),
      ...(event.step ? { step: event.step } : {}),
    };
    (sink ?? sendToBi)(safeEvent);
  } catch { /* Analytics must never interrupt trading. */ }
}
