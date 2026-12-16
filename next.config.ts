import type { NextConfig } from "next";
import { getRpcGateway, getRpcUrls } from "./lib/rpc-config";

const spotDocsUrl = (
  process.env.NEXT_PUBLIC_SPOT_DOCS_URL ||
  "https://docs.orbs.com"
).replace(/\/$/, "");

const rpcUrls = getRpcUrls();
const rpcGateway = getRpcGateway();

const nextConfig: NextConfig = {
  agentRules: false,
  // Partner is a public integration identifier needed by browser-side Spot clients.
  env: {
    NEXT_PARTNER: process.env.NEXT_PARTNER || "",
    NEXT_SETUP: process.env.NEXT_SETUP || "",
    // Publish network IDs only; the corresponding RPC URLs stay server-side.
    NEXT_PUBLIC_RPC_CHAIN_IDS: rpcGateway ? "" : Object.keys(rpcUrls ?? {}).join(","),
  },
  devIndicators: false,
  // Deploy runtime variables separately; local env files must not become
  // function dependencies that conflict with .vercelignore during upload.
  outputFileTracingExcludes: {
    "*": [".env*"],
  },
  async redirects() {
    if (process.env.NEXT_PUBLIC_DEVELOPER_TOOLS === "false") return [];
    return [
      {
        destination: `${spotDocsUrl}/advanced-orders/direct`,
        permanent: true,
        source: "/developers/liquidity-hub",
        has: [{ type: "query", key: "debug", value: "true" }],
      },
      {
        destination: `${spotDocsUrl}/advanced-orders/direct`,
        permanent: true,
        source: "/developers/orders-sink",
        has: [{ type: "query", key: "debug", value: "true" }],
      },
      {
        destination: `${spotDocsUrl}/advanced-orders/direct`,
        permanent: true,
        source: "/developers/orders-sink/direct",
        has: [{ type: "query", key: "debug", value: "true" }],
      },
      {
        destination: `${spotDocsUrl}/advanced-orders/react`,
        permanent: true,
        source: "/developers/orders-sink/react",
        has: [{ type: "query", key: "debug", value: "true" }],
      },
    ];
  },
  serverExternalPackages: ["pino", "thread-stream"],
};

export default nextConfig;
