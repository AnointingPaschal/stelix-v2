# Circle User-Controlled Wallets — Stelix 2.0 (Arc, hybrid)

Circle UCW (non-custodial MPC) alongside the existing self-custody
wallet. The self-custody wallet (seed phrase, BNB/Base/ETH/Polygon/
Solana) is untouched — Circle is an additional option for Arc only.
A user can hold BOTH: the Wallets sheet (AppShell) lists the
self-custody wallets and the Circle wallet (Arc logo) side by side.

## Decision: UCW, not DCW (2026-11-29)

UCW is the built path: the mobile client (`src/lib/circle.ts`,
`src/store/CircleWalletContext.tsx`, `src/app/circle.tsx`), the
admin Worker `/api/circle/*` endpoints, and the App ID are all in
place. DCW has no code anywhere in the repo and no DCW work was
started — and the same API key would hit the same Wallets-product
403 (see below), so DCW would not fix the blocker. Do NOT build DCW.

## What works, where

| Situation | Circle |
|---|---|
| EAS release APK / development build | Available **once** a working key is saved (below). |
| Expo Go (incl. Termux phone testing) | **NOT available.** The Circle SDK is a native module Expo Go does not ship. The app still launches; Circle shows "Not available right now." Nothing crashes from the probe itself — but Metro preloads the bundled SDK, so Expo Go may still fail at launch now the package is installed. That breakage is expected and accepted by the user; the EAS build is the supported path. |
| Web build (`expo export --platform web`) | **NOT available.** Same disabled state. The SDK is only ever loaded by a dynamic import on native, so web export is unaffected. |
| No working Circle key saved yet | Disabled with "This wallet is not set up yet. Please check back later." No fake wallet, no fake balance. |

## What still needs doing (not done by the mobile integration)

1. **Circle API key — BLOCKED (verified again 2026-11-29).** The
   connector-held key STILL returns HTTP 403 Forbidden on
   `GET /v1/w3s/config/entity`. It has no Wallets product access —
   most likely a Restricted key without Wallets permission, or an
   entity-level Wallets entitlement gate. Only the user can fix that
   in Circle Console (Standard key, or Restricted with Wallets at
   least Read), then the working key must be saved in the admin
   **API Keys page with the name `circle`** (that stored key takes
   precedence over the `CIRCLE_API_KEY` Pages secret — and neither
   exists today: D1 `api_keys` is empty and the Pages secrets do not
   include `CIRCLE_API_KEY`). The moment that key is saved, the
   mobile integration lights up: `GET /api/circle/config` reports
   `circleReachable` / `circleAppIdMatches`, the provider probe
   passes, and wallet creation works. Until then Circle stays
   honestly disabled — the config probe is the gate, not a guess.
2. **Circle App ID — DONE (2026-11-27).** The user supplied his exact
   App ID, `d15deb9f-8d3c-5c06-be01-de05897d30ea`, now the default in
   `src/lib/circle.ts` (`DEFAULT_CIRCLE_APP_ID`) and in `app.json`
   `expo.extra.circleAppId`. An App ID is a public identifier, not a
   secret. `EXPO_PUBLIC_CIRCLE_APP_ID` still overrides it when set. Do
   NOT invent any other App ID. (Still unconfirmed against Circle's
   own API until the key above returns 200 with `data.appId` matching
   it — the admin `GET /api/circle/config` check does exactly that
   comparison once the key is accepted.)
3. **Backend endpoints on the admin Worker** (`https://stelix-admin.pages.dev`)
   — DONE and deployed (verified in commits cf1cf074 and 3270b7a8):
   - `POST /api/circle/users` → `{ userId, userToken, encryptionKey }`
     (fresh `userToken` per session; the API key stays server-only)
   - `POST /api/circle/challenges` → `{ challengeId, type }`
     Types: `SET_PIN`, `CREATE_WALLET`, `TRANSFER`, `CONTRACT_EXECUTION`.
     The Worker calls Circle's server API with the API key.
   - `GET /api/circle/wallets[?userId=]` → `[{ id, address, blockchain, state, accountType }]`
   - `GET /api/circle/transactions/:id` → transaction status + `txHash`
   - `GET /api/circle/config` → `{ configured, appIdConfigured, blockchains }`
     plus the live `circleReachable` / `circleAppIdMatches` probe.
   Until a working key is saved, these return the honest "not set up
   yet" state (a 404/501 is mapped to it).
4. **EAS build** — the release APK / dev build that actually contains
   the Circle native module. `npx expo prebuild` picks up the two Circle
   config plugins in `app.json` (`withCopyFiles`, `podfile-modifier`).
   Do NOT test Circle in Expo Go and expect it to work.
5. **Android Gradle auth (EAS build blocker, not code).** The SDK
   depends on `w3s-android-sdk` from GitHub Packages, which needs
   authentication: EAS secrets `PWSDK_MAVEN_USERNAME` (GitHub username)
   and `PWSDK_MAVEN_PASSWORD` (a GitHub PAT with `read:packages`) must
   be set on the EAS project, AND the project-level
   `android/build.gradle` must add the `maven.pkg.github.com/circlefin/w3s-android-sdk`
   repository (via `prebuild-sync-src/android/build.gradle`, copied in
   by the `withCopyFiles` plugin — no such file exists yet). Without
   both, the Android EAS build fails resolving the native SDK. The
   plugin itself is safe when the sync folder is absent (it logs and
   skips).

## SDK (2026-11-29)

- Installed: `@circle-fin/w3s-pw-react-native-sdk` **2.2.9** via
  `npx expo install` (the version in the Stelix plan).
- Compatibility evidence, checked live: the package's own
  `peerDependencies` are all open (`expo`, `react`,
  `react-native`, `expo-modules-core` — every one `*`), so it
  installs cleanly under Expo SDK 58 / React Native 0.88.1. Circle's
  own README system-requirements table (shipped in the installed
  package) lists minimum React Native 0.60+ / Expo SDK 49+, but
  **recommended React Native 0.76–0.81 / Expo SDK 54+** — so
  RN 0.88.1 / Expo 58 is above Circle's validated range. Install
  succeeded and `tsc` + jest are green; the real proof is the EAS
  build (native compile) and a phone test with a working key. A
  newer 2.2.10 exists on npm but was NOT used — the plan pins 2.2.9.
- Verified against the installed 2.2.9 files: the named export
  `WalletSdk` has `init({ endpoint, appId })`,
  `execute(userToken, encryptionKey, challengeIds, onSuccess,
  onError)` (callback style) and `setBiometricsPin`; its
  `SuccessResult` is `{ result: { status, data?: { txHash?,
  signedTransaction? } } }`. The local `CircleSdk` interface in
  `src/lib/circle.ts` matches it exactly. The default export is the
  raw native module (`requireNativeModule('ProgrammablewalletRnSdk')`)
  and is never used. `loadCircleSdk()` dynamic-imports the package
  and returns `WalletSdk`, or null (never throws) when the native
  module is absent. No static import of the SDK exists anywhere in
  the app graph.
- Jest: the SDK module is mocked in
  `src/lib/__tests__/circle.test.ts` (`jest.mock(...)` with a fake
  `WalletSdk`) so the suite stays green without a native module.

## Wallet model

- **EOA first** (cheaper, broad, gas is USDC on Arc). Arc **mainnet**
  (`ARC`, chain 5042) only.
- **SCA / Gas Station: not built, and not applicable.** Gas Station
  (Paymaster gas sponsorship) needs SCA wallets + paymaster policies
  in Circle Console; the current EOA wallet cannot use it. It stays
  unbuilt until/unless Circle wallets move to SCA. Do not build it
  for EOA.
- **Circle Gateway (unified USDC balance): NOT wired — pending.**
  Gateway is a separate opt-in product, not the native Arc USDC
  balance: a unified balance only exists after an explicit deposit
  into the GatewayWallet contract, and reading/spending it needs
  `@circle-fin/unified-balance-kit` + a Circle Wallets adapter + a
  deposit flow + a Gateway API endpoint the admin Worker does not
  have. The Circle wallet shows native USDC on Arc only (live from
  the Arc RPC). Verified Arc Mainnet addresses, kept in
  `src/lib/circle.ts` for the follow-up (do NOT use until the
  Gateway flow is built): GatewayWallet
  `0x77777777Dcc4d5A8B6E418Fd04D8997ef11000eE`, GatewayMinter
  `0x2222222d7164433c4C09B0b0D809a9b52C04C205`, USDC
  `0x3600000000000000000000000000000000000000` (6 decimals, also
  the live balance source). Sources: Arc's official contract
  reference (docs.arc.io) + Circle Gateway docs, cross-checked
  2026-11-29.
- **CCTP stays in the custodial wallet only.** It is NOT in the
  Circle wallet.
- **PIN / email OTP / social**: the Circle SDK UI handles PIN setup and
  per-transaction approval (`sdk.execute(userToken, encryptionKey,
  [challengeId])`). The app never sees or stores the PIN.
- **Session secrets**: `userToken` + `encryptionKey` live in memory only
  (`CircleWalletContext` ref/state). Only wallet id + address are
  persisted (kv `stelix.circle.wallets.v1`); balances are always read
  live from the Arc RPC.

## Files

- `src/lib/circle.ts` — config, gating, lazy SDK loader (real dynamic
  import, restored 2026-11-29), admin-Worker API client, challenge
  payload builders, verified Gateway addresses (not wired). No static
  import of the SDK or expo-constants anywhere in this file.
- `src/lib/circleVault.ts` — builds the approve + `createLock`
  contract-execution steps for StelixVault. Refuses honestly when no
  vault is deployed (today: always) or the chain is not Arc.
- `src/store/CircleWalletContext.tsx` — provider: status, user session,
  wallets, PIN setup, wallet creation, USDC send, vault lock. The
  backend config probe gates `ready`: if the admin says Circle is not
  set up, status becomes `not-configured` even with an App ID + SDK.
- `src/app/circle.tsx` — Circle Arc wallet screen: status, create
  wallet, PIN setup, address + live USDC balance (Arc RPC), Send USDC.
  Arc only — no chain switch on this screen. (Also fixed 2026-11-29:
  the balance error used to show even after a successful read.)
- `src/components/AppShell.tsx` — Wallets sheet: the Circle wallet
  row (Arc logo, address when one exists) sits alongside the
  self-custody wallets and opens the Circle screen. The header chain
  pill still belongs to the self-custody wallet; a full shared
  "active wallet" state would need AppContext changes (not done —
  another agent owns it).
- `src/app/onboarding.tsx` — wallet choice: "Arc — Circle wallet (no
  seed phrase)" (Arc logo) vs "Self-custody wallet (seed phrase)".
- `src/app/vault/create.tsx` — when a Circle Arc wallet is active and
  the chain is Arc, the lock is signed via Circle challenges instead
  of the password modal. The existing vault-not-deployed refusal still
  runs first, so no Circle lock can be created until a vault exists.
- `src/app/_layout.tsx` — `CircleWalletProvider` under `AppProvider`;
  `circle` route registered.
- `app.json` — Circle config plugins + `extra.circleAppId`.
- `metro.config.js` — the old Circle SDK blockList was removed
  (2026-11-29) so the EAS build can bundle the SDK.

## Silent rule (user instruction, 2026-11-29 — overrides older docs)

The wallet never mentions the admin, sync, backend, infrastructure,
SDKs, or how anything works. No user-facing "Expo Go" text anywhere
(the old "Needs the installed Stelix app — not available in Expo Go"
line is gone from onboarding; the internal `expo-go` status still
exists but its message is just "This wallet is not available right
now."). Code comments may still name these things; user-facing
strings may not. The earlier instruction in this file that the UI
"must say that everywhere Circle appears" is deleted — the user
overrode it.

## Honest limits (do not remove these from the UI)

- Circle UCW alone **cannot auto-sell**: every transaction needs user
  approval in the Circle PIN UI. Auto-sell happens only in StelixVault
  via the keeper. Never claim Circle auto-sells.
- No vault is deployed anywhere yet, so **Vault Create Lock via Circle
  always refuses** ("Locking is not available on Arc yet") until a vault
  address is registered in admin.
- The mobile app never calls `api.circle.com` and never holds the
  Circle API key.
