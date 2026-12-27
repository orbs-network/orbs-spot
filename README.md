# Spot integration example

Use this repository to add Spot swaps, TWAP, limit, stop-loss, or take-profit orders to an app.
It uses `@orbs-network/spot-ui` 2.2.19 with the app’s own wallet and UI.

## Start here

1. Read [the example guide](examples/spot/README.md), then choose [swaps](examples/spot/spot-swap.ts) or [advanced orders](examples/spot/advanced-orders.ts).
2. Adapt that flow to your app’s wallet, tokens, chain, and Spot partner. Reuse your existing services.
3. Validate the integration with the checks below and the browser demo.

For SDK integration guidance, start with [the example guide](examples/spot/README.md)
and the version-matched skills bundled with the installed SDK.

## White-label setup

Copy `.env.example` to `.env.local` and configure your brand before building.
The app uses the default public RPC endpoint from each chain definition without
additional setup. Set `NEXT_PUBLIC_PROJECT_ID` to enable
WalletConnect and mobile pairing; without it, browser-injected wallets and Safe
apps can still connect. `APP_ID` identifies the fork in RPC requests; give each
deployment a stable, unique ID. Every fork uses the reference layout independently
of `APP_ID` and `NEXT_PARTNER`. Set `APP_NAME`, `APP_WORDMARK`, `APP_LOGO_URL`, `APP_LOGO_ALT`,
`APP_ICON_URL`, `APP_APPLE_ICON_URL`, `APP_TITLE`, `APP_DESCRIPTION`,
`APP_TRADING_LABEL` and `NEXT_PUBLIC_APP_URL` for your brand and wallet metadata. Put local images in
`public/` and refer to them by an absolute path such as `/brand/logo.svg`.
Leave the optional wordmark empty if the logo already contains your name.

`APP_DEFAULT_THEME` chooses `light` or `dark` on a first visit; visitors can
still switch modes. Set `APP_PRIMARY_COLOR` to a six-digit hex color (for example,
`APP_PRIMARY_COLOR='#2563eb'`) to generate coordinated light and dark palettes. Set a non-Orbs `APP_ID` for custom branding. `APP_THEME_LIGHT` and `APP_THEME_DARK` are JSON objects
containing any of the style and color properties in
[PartnerStyles](lib/partners/types.ts). For example:

```dotenv
APP_THEME_LIGHT='{"fontFamily":"Arial, sans-serif","radius":"1rem","colors":{"background":"#ffffff","primary":"#175cd3","primaryForeground":"#ffffff"}}'
APP_THEME_DARK='{"colors":{"background":"#101828","primary":"#84adff","primaryForeground":"#101828"}}'
```

Without `APP_PRIMARY_COLOR`, unspecified values retain the reference palette.
With it, explicit theme JSON values override the generated palette. Check text
contrast and branding in both modes. Color values are CSS
values; avoid semicolons or braces. Settings are applied at build time: rebuild
when changing them. Set the same `APP_*` values in the server runtime environment too, so dynamic
pages and RPC requests use the same branding and identity.
Never put secrets in `NEXT_PUBLIC_` variables, which are
included in browser bundles.

Set `NEXT_PLATFORM` to your platform ID to tag quotes and submissions and filter order history.
A nonblank platform ID selects `launch` by default. Without a platform ID, `NEXT_PARTNER` defaults to `launch`.
With developer tools enabled, open `?debug=true` to switch partners or select Launch and apply
a platform ID (`?debug=true&partner=launch&platformId=example`). Choose **Reset** to restore the configured ID. Switching away from Launch removes the override.
Both values are public and included in the rendered page. Reload the page after editing them in local development.
Confirm that the partner is enabled for the chains you intend to support
before live trading. The developer playground remains available at `/dev` in
local and deployed builds, including the Demo and SDK examples.

The app sends host funnel events to the same Orbs BI endpoint as the Spot SDK.
Host events include the site origin, an ephemeral session ID, product and event
type, but no wallet addresses or token amounts. Submission success means the
order was accepted; fills are reported separately when observed in the open app.
The developer playground does not send host funnel events. SDK analytics is a
separate stream with its own payload and is disabled for playground clients.

## Prefill order duration

Use `/?tab=limit&orderDuration=30m` to start a limit order with a 30-minute expiry.
TWAP, Stop Loss and Take Profit also support `orderDuration`. Use a positive whole
number followed by `m`, `h` or `d`, such as `1h`, `24h` or `7d`. Manual edits
take precedence. Malformed values fall back to the usual defaults. The SDK
validates the duration against the order schedule. Swap ignores this parameter.

## Deploy your fork

1. In `.env.local`, set your brand and `NEXT_PARTNER`. To enable WalletConnect,
   create a partner-owned project, set `NEXT_PUBLIC_PROJECT_ID`, and allow the
   exact site origin in its dashboard. Set `NEXT_PUBLIC_APP_URL` to that origin.
2. RPC setup is optional: by default the app uses public endpoints from the chain
   definitions. These endpoints can throttle requests or become unavailable, so
   monitor them and use a managed provider for production capacity. To override
   them, configure `RPC_URLS` as a JSON object mapping supported chain IDs to private
   HTTP(S) RPC URLs, for example `'{"1":"https://ethereum.example","56":"https://bsc.example"}'`.
   With `RPC_URLS` alone, only the listed trading networks appear. Alternatively,
   use `RPC_URL` for a chain-aware gateway that accepts `chainId` and `appId`
   query parameters. If both are set, unmapped chains use the gateway. The app
   verifies `eth_chainId` before using an RPC endpoint.
   With public defaults, browser RPC reads go directly to the public RPC, which
   must allow browser requests and can see wallet addresses and the user's IP.
   When either RPC setting is configured, browser reads use server-side routes.
   Run `yarn check:public-rpcs` to check each trading network's public endpoint,
   browser CORS, chain ID and 40-call multicall. This is a point-in-time health
   check, not a load test or an availability guarantee. Server-side upstream
   429s emit `rpc_rate_limited` events with the route and chain ID in host logs.
   Set `RPC_LOG_REQUESTS=true` to log server route request counts by chain;
   direct browser-to-public-RPC traffic requires separate provider monitoring.
   Ethereum and Monad browser reads can fail over to a second public endpoint
   after a provider outage or rate limit; other networks have one endpoint.
3. Set the same build and server environment values on a host that supports
   Next.js server routes. `NEXT_PARTNER`, `NEXT_PLATFORM`, `NEXT_PUBLIC_*`, branding, and the
   configured RPC network IDs are selected at build time; rebuild after changes.
   `RPC_URLS` and `RPC_URL` remain server-side. Never put keys in public values.
4. Protect `/api/rpc`, `/api/balances`, and `/api/transaction-receipt` with your
   host's shared per-client rate limiter or WAF. `RPC_RATE_LIMIT_PER_MINUTE`
   sets an additional per-instance ceiling (default 600; `0` disables it).
   Instance limits are not shared across servers and do not replace host-level limits.
5. Run `yarn typecheck`, `yarn lint`, `yarn build`, and `yarn audit --groups dependencies`.
   On the actual host, verify each enabled network's RPC chain, token data, prices,
   quotes, and wallet connection. Confirm partner activation separately; use
   read-only checks unless real trading is explicitly authorized.

## Set up a fork with an agent

Skills in the shared [agent-skills repository](https://github.com/orbs-network/agent-skills) guide an agent through branding, configuration, and
verification: [spot-dex-launch](https://github.com/orbs-network/agent-skills/blob/f6c45ebb78df1950e0482f66af046113551cd8f9/skills/spot-dex-launch/SKILL.md)
and [spot-theme](https://github.com/orbs-network/agent-skills/blob/f6c45ebb78df1950e0482f66af046113551cd8f9/skills/spot-theme/SKILL.md). In an agent chat opened
on your fork, you can start with a prompt such as:

> Use spot-dex-launch to brand this app as Acme Swap. Use my logo at
> `./acme-logo.svg`, a dark theme, and `#3b82f6` as the primary color.
> Choose sensible defaults for missing visual details and show me the local
> preview.

For partner builds set `NEXT_PUBLIC_DEVELOPER_TOOLS=false` locally and in the host build environment. This disables the developer routes and partner/backend query overrides. The reference build retains its existing behavior when the setting is absent.

For Portal launches, set `APP_BUILDER_NAME` to the confirmed public builder name in both build and runtime environments. Leave it empty for an unbranded reference build. Run `SPOT_BRAND_PREVIEW=false yarn dev` and verify the regular trading page, including the exact “Operated by: ” footer, on desktop and mobile before uploading. Keep the wallet disconnected.

For diagnostics only, run `SPOT_BRAND_PREVIEW=true yarn dev` to review the configured brand mark, palette and swap panels locally. This view mounts no wallet or trading providers. Restart normally for live interface checks. Production always uses the regular setup checks.

Supply your actual Spot partner identifier and partner-owned WalletConnect configuration
when available. RPC configuration is optional. Never paste private keys or seed phrases into
an agent prompt. For a later appearance-only change, ask for `spot-theme`.
Configure deployment for your own fork and hosting project.

## The SDK flow

The swap form accepts an input amount or a receive target. Output entry calls
`client.getQuote({ inToken, outToken, outAmount, user, slippage })` for the same pair.
Review the returned `quote.request.inAmount` as the fixed spend before wallet actions.
Both quote directions use the selected slippage percentage, which defaults to 0.75% in Auto mode.
Token prices are cached separately for USD displays and minimum-value checks.
Review displays the percentage captured in the quote.
Preparation signs that percentage in basis points and preserves the quote's minimum unchanged.

After wrapping and approval, the app checks the quote age immediately before signing.
It reuses quotes up to and including 60 seconds old. For an older quote, it fetches the
same fixed input and signs the returned minimum. The signed order expires three minutes after preparation.

The host confirms wrapping and allowance, then prepares, signs, and submits:

```ts
const signingQuote = Date.now() - quote.receivedAt > 60_000
  ? await client.getQuote({ ...quote.request, signal })
  : quote;
const prepared = await client.prepareSwap({ quote: signingQuote, account, signal });
const { signerAddress, typedData } = prepared.signingRequest;
const signature = await walletClient.signTypedData({ ...typedData, account: signerAddress });
const accepted = await client.submitSwap(prepared.order, signature);
// Acceptance is not a fill. Poll client.getOrder({ orderId: accepted.id, signal }).
```

Advanced orders use `calculateOrder({ orderType, ...inputs })`, then
`client.prepareOrder({ form, account, inputTokenAddress, outputTokenAddress })` and `client.submitOrder`.
The [standalone examples](examples/spot/) show the surrounding wallet steps and status handling.

## Find the app implementation

| Task | Start with |
| --- | --- |
| Quote request and request identity | [lib/swap/quotes.ts](lib/swap/quotes.ts) |
| Token USD-price cache | [lib/spot/prices.ts](lib/spot/prices.ts) |
| Swap wallet sequence | [lib/swap/execution.ts](lib/swap/execution.ts) |
| Fill polling | [lib/swap/settlement.ts](lib/swap/settlement.ts) |
| Reload recovery | [lib/swap/activity.ts](lib/swap/activity.ts) |
| Advanced-order calculation | [components/advanced-order/use-order-form.ts](components/advanced-order/use-order-form.ts) |
| Advanced-order wallet sequence | [lib/spot/execution.ts](lib/spot/execution.ts) |
| Wallet adapter | [components/advanced-order/hooks.tsx](components/advanced-order/hooks.tsx) |
| Client cache and wallet history | [lib/spot/queries.ts](lib/spot/queries.ts) |
| Cancellation | [lib/spot/cancellation.ts](lib/spot/cancellation.ts) |
| Downloadable code source | [sdk-flow-examples.ts](features/developer-tools/snippets/sdk-flow-examples.ts) |

Execution modules work independently of React. React hooks connect them to the playground’s state,
wallet, and controls. Use the standalone examples to learn the SDK calls; use the app executors
when studying duplicate guards, wallet changes, and background submissions.

## Run and verify

Use Node 22.23.1 and Yarn 1.22.22, the versions used to verify this app.

```bash
yarn install --frozen-lockfile
yarn dev
```

Open [the developer playground](http://localhost:3000/dev). Select a pair, enter an amount,
and choose **Demo** to step through the integration without signing or submitting.
Use `/dev?tab=twap` for advanced orders and `/dev/orders?mockorders=true` for sample history.
For WalletConnect, allow the exact site origin in the Reown project dashboard;
`NEXT_PUBLIC_APP_URL` supplies wallet metadata and does not replace that allowlist.

```bash
yarn typecheck  # Includes the standalone TypeScript examples
yarn lint
yarn build
```

Keep the standalone examples aligned with the playground downloads in
`features/developer-tools/snippets/sdk-flow-examples.ts`.

SDK instructions matching the installed version are bundled under
`node_modules/@orbs-network/spot-ui/dist/integration-skills/`: `spot-swap-integration/SKILL.md`
for swaps and `spot-advanced-orders-integration/SKILL.md` for advanced orders, history, and cancellation.
See also the SDK repository guides for [swaps](https://github.com/orbs-network/spot-ui/tree/master/skills/spot-swap-integration)
and [advanced orders](https://github.com/orbs-network/spot-ui/tree/master/skills/spot-advanced-orders-integration),
[integration documentation](https://docs.orbs.com/), and [live playground](https://spot-app.orbs.com/).
