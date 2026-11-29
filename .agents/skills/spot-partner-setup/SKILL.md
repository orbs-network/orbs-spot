---
name: spot-partner-setup
description: Configure, preview, publish, or update a partner-owned Spot app from a short brief, including branding, deployment, and a separate trading-activation handoff. Use when a user wants to launch, white-label, or set up their own Spot trading app.
---

# Set up a Spot partner app

Turn a partner's brief into a branded copy of this app, preview it, and (when asked) publish it to an authorized host. Keep messages to the user short and non-technical; make routine technical choices yourself.

## Shared workflow

Read the [shared launch policy](https://github.com/orbs-network/agent-skills/blob/ee2d8acb1d87840660f592d6a56e4f1c2c5b5905/skills/launch-policy/SKILL.md) and its workspace setup instructions before preparing the project. Resolve every shared reference at that same revision. A verified clean copy at the pinned commit or the official raw files at that revision work without installing a skill. Load hosting selection only for an authorized publication, Netlify guidance only for Netlify, and wallet setup when applicable. Keep the product-specific configuration, checks and review gates below. If instructions are unavailable, continue local work and use the documented product fallback where it covers the missing step.

## Ground rules

- **Customize, don't rebuild.** Reuse a suitable checkout on its current branch, preserving unrelated changes. If none exists, obtain the official Orbs Spot source in a suitable local folder; a GitHub account or hosted fork is not required for local setup or direct deployment. Create a partner-owned hosted fork only when requested and authorized. Do not propose or create a setup branch, switch branches, scaffold a replacement, reset, reinitialize, or overwrite local changes unless the user explicitly requests it. Follow current source and `README.md` if these instructions are stale.
- **Branding only.** Keep the reference layout, spacing, typography, components, responsive behavior, swap/advanced-order forms, quote protections, wallet guards, history, cancellation and settlement. Change other UI only on explicit request.
- **Nothing invented.** Never fabricate logos, RPC or WalletConnect credentials, contracts, a partner ID, or activation. If something is missing, continue with what you can and report what it blocks.
- **Secrets stay private.** The user may provide an RPC endpoint URL, including its embedded provider credential, for the agent to configure; prefer a secure input method when available. Never ask for passwords, standalone tokens, private keys or seed phrases in chat; the user signs in to services in their own browser. Treat RPC URLs as secrets: never repeat or print them, and never put them in `NEXT_PUBLIC_*` values, source, logs or `DEPLOYMENT.md`.
- **Authorization.** A request to launch or deploy authorizes publishing to the user's intended account within their stated limits. It does not authorize Git commits or pushes to any repository, spending, paid upgrades, auto-recharge, DNS changes, custom-domain purchases, messages to third parties, or signing/sending transactions. Perform these only when explicitly authorized.
- **Publication ≠ activation.** A live site, a build, or SDK initialization does not prove the partner or its chains are enabled for trading. Always report the two separately.

## 1. Read and plan

Read `README.md` (white-label and deploy sections), `.env.example`, the [spot-theme skill](../spot-theme/SKILL.md) and, if present, the ignored `DEPLOYMENT.md`. Reuse the recorded folder, site and settings after verifying they belong to the intended partner. A record may describe a blocked or incomplete launch: resume any unfinished setup and verification. For an established deployment, apply the requested change and run the relevant checks rather than repeating completed setup.

Collect from the brief, asking only for what is missing and necessary:

| Value | Variable | If missing |
| --- | --- | --- |
| App name, logo, light/dark default, primary color | `APP_*` (see spot-theme) | Ask once; offer text-only branding; choose reversible defaults if the user delegated design |
| Spot partner ID | `NEXT_PARTNER` | Use the one supplied by the Portal; otherwise `external`. Don't ask about activation as a routine setup question; clarify or report uncertainty when it matters to the handoff |
| Stable app ID | `APP_ID` | Derive a unique, non-`orbs` camelCase ID from the app name. Distinct from `NEXT_PARTNER` |
| Chains and RPC | `RPC_URLS` (JSON chain ID → URL) or `RPC_URL` (chain-aware gateway) | Reuse existing partner configuration when present. When needed, ask whether they already have an RPC service, briefly explaining that it connects the app to blockchain networks; help them set one up if not. The agent determines and configures the networks |
| WalletConnect project | `NEXT_PUBLIC_PROJECT_ID` | Optional. Without it, injected wallets and Safe still work; explain setup at handoff |

### Help with RPC

- Infer intended networks from the brief, existing partner settings and available service information. Check which networks the app, partner and provider support; do not assume an endpoint for one network supports others. If the intended networks cannot be determined, ask a plain-language question such as which networks their customers should trade on, offering relevant choices. Do not ask for chain IDs or JSON.
- Complete a requested branding preview before asking for an RPC account. If the user has a provider, help them locate the HTTP endpoint URLs and use a secure input method when available. If they do not, recommend one suitable provider (for example [Alchemy](https://www.alchemy.com/)) after checking its current network coverage, pricing, free-tier limits and payment requirements. Explain any meaningful limits or potential charges before signup; never promise a free plan without verifying it. Respect their preference for a different provider.
- Guide them to sign up or sign in in their own browser, completing authentication themselves. With available tools and authorization, help create or select their project and obtain the endpoint URLs; otherwise give short, current step-by-step guidance using the provider's documentation. Ask the user to share the endpoint URLs only if the agent cannot retrieve them securely. Never request passwords, private keys or recovery phrases. Do not create a paid plan or enable billing without explicit authorization.
- Configure the supplied endpoints yourself and verify their network identities with read-only checks without exposing URLs or credentials. If signup or access is blocked, continue branding and any available preview, explain what remains unavailable, and resume once access is provided. Never use another partner's credentials or substitute a public endpoint without checking its suitability and the user's constraints.

## 2. Configure

1. Use the Node version in `.nvmrc` and the versions documented in `README.md`; run `yarn install --frozen-lockfile`.
2. Put assets in `public/` and reference them with root-relative paths (`/brand/logo.svg`).
3. Write partner values, including supplied RPC endpoints, into the ignored `.env.local`, keeping unrelated entries. Map chain-specific endpoints to `RPC_URLS`, or use `RPC_URL` for a chain-aware gateway. Apply branding with the spot-theme skill. Do not print secret values or expose them in command output.
4. Remember that `NEXT_PARTNER`, `NEXT_PUBLIC_*`, branding and the RPC network list are fixed at build time: restart `yarn dev` and rebuild after changes.

## 3. Configure the partner build

Set `NEXT_PUBLIC_DEVELOPER_TOOLS=false` in the local and hosting build environments. Keep the reference tools in source. Verify that the playground and inspector return 404 and that debug, partner and API query parameters cannot select a different partner or backend. Preserve existing pending-order lookup and recovery.

## 4. Preview and validate

1. For a design review before RPC setup, run `SPOT_BRAND_PREVIEW=true yarn dev` and open the home page. Verify the configured name, logo and theme at desktop and mobile widths. This local view shows branded swap panels with wallets and live quotes disabled. Share an accessible preview where supported. If the request ends at a branding preview, report what was reviewed and stop.
2. For the full app, configure the partner RPC and restart without preview mode. Run `yarn typecheck`, `yarn lint` and `yarn build`. Check branding, metadata, light/dark themes, swap and advanced-order forms, history, menus and the wallet dialog using read-only interactions.
3. Compare the configured interface with the unmodified reference at the same sizes and themes using the reference URL from the README or a temporary detached worktree. Keep the partner checkout on its current branch. Report any checks blocked by missing access.
4. Respect requested design review and publication approval. An instruction to finalize the design alone authorizes design completion only. If publication was already authorized, proceed after the required checks and approvals.

## 5. Select hosting and publish

Follow shared hosting selection after the requested design review and publication approval. Supply the Next.js deployment requirements below when evaluating each provider.

For every host, confirm the installed Next.js version, server route support, build/runtime environment, account plan and current commercial-use terms. Use supported framework-aware builds, never a static export or SPA fallback. Confirm the intended source, configured partner, supported networks, server-only secrets, API input and method restrictions, and shared rate limiting. Verify the draft before production and the stable URL afterward. Preserve existing project linkage and record any available rollback path. Do not request paid changes without authorization. Git-connected deployment is optional and requires explicit authorization for commits and pushes.

For Vercel, use the existing `vercel.json` where suitable and check [current Vercel terms](https://vercel.com/legal/terms) and [CLI guidance](https://vercel.com/docs/projects/deploy-from-cli); Hobby is restricted to personal, non-commercial use. For Cloudflare or another host, check its current official Next.js adapter and route-handler compatibility before choosing it. Do not claim a provider workflow is verified until the actual deployment checks pass.

### Netlify

Follow the Netlify procedure from the pinned shared workflow for sign-in, account ownership, cost and site naming. If unavailable, use the [local Netlify fallback](references/netlify-fallback.md). Apply these Spot-specific requirements:

1. **Build settings.** Use Netlify's [Next.js runtime](https://docs.netlify.com/build/frameworks/framework-setup-guides/nextjs/overview/) so route handlers deploy as functions — never a static export, `dist/` upload or SPA catch-all. Confirm Netlify supports the installed Next.js version. If no `netlify.toml` exists, add a minimal one:

   ```toml
   [build]
     command = "yarn build"
     publish = ".next"
   ```

   Netlify reads `.nvmrc` for Node; set `YARN_VERSION=1.22.22` in site environment variables.
2. **Environment.** `.env.local` is not uploaded and does not configure the site. Set every value from step 2 in Netlify's site environment for the production and deploy-preview contexts, with build **and** functions scopes (`APP_*` values are needed at runtime too). Mark `RPC_URL`/`RPC_URLS` as secret. See Netlify's [framework environment guide](https://docs.netlify.com/build/frameworks/use-environment-variables-with-frameworks/).
3. **Rate limiting.** `/api/rpc`, `/api/balances` and `/api/transaction-receipt` spend the partner's RPC quota. Configure and verify a shared per-client rate limit for them using the host or a WAF. The app's `RPC_RATE_LIMIT_PER_MINUTE` (default 600) is per instance and is not a distributed limit. If shared protection is unavailable, finish the local build and draft where feasible, explain the remaining exposure and possible quota costs, and ask the user how to proceed before production publication. Record any explicit decision to proceed without it.

Deploy a framework-aware draft and confirm the generated deployment includes the Next.js route handlers as functions. Verify the draft using step 6 before publishing the reviewed source and settings to production. If source, build output or relevant settings differ, rebuild and repeat the affected checks.

## WalletConnect setup

When configuring or handing off WalletConnect, load the WalletConnect skill from the pinned shared workflow. Keep Spot's `NEXT_PUBLIC_PROJECT_ID` build-time configuration and the verification and handoff steps below. If the shared skill cannot be accessed, follow the [local WalletConnect fallback](references/walletconnect-fallback.md) and report that the shared skill was unavailable. WalletConnect is optional and must not block launch when no ID was supplied.

## 6. Verify

On the draft and then the production URL: HTTPS, branding, metadata and assets, desktop and mobile, light and dark, keyboard access, direct loads and refreshes of routes, and console/network errors. Check that unsupported RPC methods, networks and malformed inputs are rejected without forwarding, and shared limits are enforced; make read-only requests to the server routes for each enabled chain, then check quotes and the wallet dialog. Confirm the partner build disables the developer routes and query overrides. If WalletConnect is configured, the exact production origin must be allowed in its dashboard; test pairing separately. Do not sign, approve, send or trade without explicit authorization. Report unverified checks as unverified.

## 7. Record and hand off

Create or update the ignored `DEPLOYMENT.md` (also after a blocked launch) with: app name, `APP_ID`, `NEXT_PARTNER`, source folder and upstream revision, asset paths, provider/account/team and site ID, draft and production URLs, pricing source and check date, environment variable names with configured/blank status (never values), rate-limit status, checks performed, and outstanding hosting or activation work. End it with a short update prompt naming the folder, this skill, the record and the site.

Tell the user, briefly:

- the production URL (only once verified), or what is pending;
- what was confirmed about trading activation for `NEXT_PARTNER` and each chain, and what was not;
- optional next steps, including WalletConnect and a custom domain, with an offer to help configure them;
- to return to the Partner Portal if they started there.

## Later updates

Reuse the verified folder, site and settings from `DEPLOYMENT.md`. Resume any unfinished setup or checks recorded there. Keep existing customization, apply the requested change and rerun the relevant checks; when publication is requested, deploy a draft, then production. Pull upstream changes only when the user asks; merge them without discarding partner customization, and re-check step 3 afterwards because upstream may add new developer surfaces.
