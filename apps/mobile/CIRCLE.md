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
   — DONE and deployed (verified in commits cf1cf074 and 3270b7a8),
   reworked 2026-11-29 (Gateway Item 1):
   - `POST /api/circle/users` → `{ userId, circleUserId }`
     (get-or-create; the device passes its UUID userId)
   - `POST /api/circle/session` → `{ userId, userToken, encryptionKey }`
     (fresh 60-minute session for the mapped Circle user — NEW)
   - `POST /api/circle/challenges` → `{ challengeId, type }`
     Types: `initialize` (PIN setup), `createWallet`, `transfer`,
     `executeContract`, `signTypedData` (EIP-712 signing for Gateway).
     The Worker calls Circle's server API with the API key.
   - `POST /api/circle/device-token/social` → `{ data: { deviceToken, deviceEncryptionKey } }`
     and `POST /api/circle/device-token/email` → same shape (the email
     call also triggers the OTP email). The SDK needs the pair before
     performLogin / verifyOTP. Social / email sign-in (Item 3).
   - `POST /api/circle/session/refresh` → `{ userToken, encryptionKey, refreshToken? }`
     Re-issues a social / email login session before its 14-day
     userToken expires (Item 3). PIN sessions do not use this — they
     re-mint via /api/circle/session.
   - `GET /api/circle/wallets[?userId=]` → `[{ id, address, blockchain, state, accountType }]`
     Also accepts the login session's userToken in the
     `X-Circle-User-Token` header (social / email wallets — no userId
     exists for them). Challenges likewise accept a `userToken` in the
     request body instead of a mapped userId (Item 3).
   - `GET /api/circle/config` → `{ configured, appIdConfigured, blockchains }`
     plus the live `circleReachable` / `circleAppIdMatches` probe, and
     `authMethods: { pin, google, apple, facebook, emailOtp }` — the
     admin-set sign-in flags (Item 3).
   Until a working key is saved, these return the honest "not set up
   yet" state (a 404/501 is mapped to it).
   **The /api/circle/* routes are public to the mobile wallet** (no
   admin session): the wallet has no admin cookie, so the old
   admin-gated routes could never have answered it — every mobile
   Circle call got 401. They are keyed by the device's UUID userId
   → `circle_users` mapping instead; executing any challenge still
   needs the user's PIN in the SDK. Only
   `POST /api/admin/circle-config` stays behind the admin session.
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

## Web SDK (2026-11-30) — the browser path

- Installed: `@circle-fin/w3s-pw-web-sdk` **1.1.11** via
  `npx expo install`. It is the browser counterpart of the RN SDK:
  same challenge model (the Worker creates the challenge
  server-side; the SDK executes it in Circle's hosted UI — an
  iframe at pw-auth.circle.com), same session secrets (userToken +
  encryptionKey from POST /api/circle/session), same App ID.
- Why it exists: the Android PIN flow is still broken on build #7
  (see "Android PIN failure" below) and the user forbade further
  APK builds until the flow is proven on the browser.
- Wiring: `src/lib/circleWebSdk.web.ts` wraps `W3SSdk` behind the
  same `CircleSdk` interface the provider already uses
  (`init`/`execute`/`getDeviceId`); Metro resolves that file instead
  of `circleWebSdk.ts` on the web build, so the Web SDK never enters
  the native bundle. `loadCircleSdk()` in `src/lib/circle.ts`
  branches on `isWebBrowser()` (a real browser tab — `document`
  exists — so Jest/Node never takes the web branch), and
  `probeCircleSupport()` now attempts the web SDK load instead of
  ruling web out. No Worker change: the Web SDK needs nothing the
  Worker does not already serve.
- `getDeviceId()` MUST be called after init — without it `execute()`
  silently fails (Circle docs + the SDK's own source). The wrapper's
  `init` does it and caches the id for the sync `getDeviceId()` /
  `deviceId` accessors.
- Scope: PIN only. The provider offers PIN alone on web
  (`visibleAuthMethods` filters to `pin` when `isWebRuntime()`).
  Social login needs `loginConfigs` (Google client ID + redirect
  URI, Firebase config for Apple) plus OAuth redirect rehydration
  the provider does not have yet; email OTP needs the code typed in
  Circle's iframe UI rather than the app's own code box. The
  wrapper's `performLogin` / `verifyOTP` reject honestly on web
  instead of pretending to work.
- Known web gap: a transfer challenge result on web carries no
  `data` (per the Web SDK's own .d.ts — only sign-transaction /
  sign-message results carry `data.txHash`), so a web send resolves
  with no txHash and the provider says so honestly ("could not be
  confirmed — check History"). The mapping passes `data` through
  when Circle's service does send it. Wallet creation is
  unaffected (it ignores the execute return and re-lists wallets).

## Android PIN failure (2026-11-30) — still open, do not guess again

- Symptom (build #7, user's screenshot 17:22 WAT): "PIN setup did
  not work. Try again. (-1) java.lang.Class cannot be cast to
  java.lang.reflect.ParameterizedType" — identical to build #6.
  The screenshot shows the new Google/email chooser UI, so it IS
  build #7.
- What was ruled out: the c43375d4 ProGuard fix IS in the release
  build — a read-only prebuild inspection (2026-11-30) showed the
  generated `android/app/proguard-rules.pro` contains the full
  block (`-keepattributes Signature`, `-keep class
  com.google.gson.**`, `-keep class
  circle.programmablewallet.sdk.**`, `-keep class
  com.circlefin.programmablewalletrnsdk.**`) and build.gradle uses
  it (`proguardFiles getDefaultProguardFile(
  "proguard-android-optimize.txt"), "proguard-rules.pro"`).
- Where the throw is: NOT in the RN bridge source — a grep of the
  installed 2.2.9 package's `android/` finds no `TypeToken`,
  `ParameterizedType` or `Gson`; the bridge only forwards to
  `circle.programmablewallet.sdk.WalletSdk.execute()` (see
  `ProgrammablewalletRnSdkModule.kt`). The throw is inside the
  binary native SDK AAR (`circle.programmablewallet:sdk:1.0.1102`,
  from the RN SDK's `android/build.gradle`) or one of its transitive
  dependencies. The exact throw site could NOT be determined from
  available sources: the AAR cannot be fetched from this VM (GitHub
  Packages returned 401 for the workspace token — it lacks
  `read:packages` for Circle's repo; the working Maven credentials
  live only as Expo secrets). Mechanism consistent with the
  evidence: R8 full mode (AGP 8 default) strips generic `Signature`
  metadata from code the keep rules do not cover — the same
  `ClassCastException … ParameterizedType` pattern as Retrofit +
  Gson services whose generic `Call<T>` / `TypeToken` signatures
  live outside the kept packages. Do NOT guess another ProGuard
  tweak: the next phone attempt needs either the AAR inspected
  (with the real Maven credentials) or a newer RN SDK version
  checked against Circle's changelog — and it must be proven on
  the browser first (user's instruction, 2026-11-30).

## Wallet model

- **SCA first (2026-11-29, Item 4).** NEW Circle wallets are Smart
  Contract Accounts (`accountType: 'SCA'`) on Arc **mainnet** (`ARC`,
  chain 5042) only. An SCA address is counterfactual / deterministic
  — known immediately, usable to receive funds before any on-chain
  deployment — and the contract deploys lazily on the wallet's first
  outbound transaction (that first tx pays the deployment gas;
  per-tx gas is higher than EOA from contract-validation overhead,
  but on Arc the absolute cost is small). The mobile sends `'SCA'`
  in both the PIN-setup (`initialize`) and wallet-creation
  (`createWallet`) challenges — the initialize challenge also creates
  the first wallet, so it must carry the same type or the user would
  end up with an EOA wallet first and an SCA wallet second. The
  Worker validates `accountType` (`'EOA' | 'SCA'`, default `'EOA'`
  when an older client sends none) and passes it through to Circle
  in `buildCircleChallengeRequest()`.
- **EOA wallets keep working, side by side.** Existing EOA wallets
  CANNOT be converted — only new wallets are SCA. The app prefers an
  Arc SCA wallet, then an Arc EOA wallet, then any Arc wallet
  (`selectActiveCircleWallet` in `src/lib/circle.ts`, unit-tested).
  Verified 2026-11-29: live D1 `circle_users` is EMPTY (read-only
  `SELECT` via the Cloudflare API — zero rows), so no Circle user and
  no Circle wallet of either type has ever been registered; the
  switch is clean and nothing was converted or touched.
- **Gas Station: Console policy only, no code (Item 4).** There is no
  SDK call, flag, or per-transaction field for sponsorship — verified
  against the installed SDK 2.2.9: `WalletSdk.init` takes only
  `endpoint` + `appId` (+ `settingsManagement`), `execute` takes
  only `challengeIds`, and no sponsorship / paymaster option exists
  anywhere in the SDK types; the server challenge bodies carry no
  paymaster field either. Once a wallet is SCA, a Gas Station policy
  in Console sponsors its gas automatically. Circle **Paymaster is
  NOT built and NOT an option**: it is permissionless USDC-for-gas
  (+10% surcharge) on Arbitrum / Avalanche / Base / Ethereum /
  Optimism / Polygon / Unichain — Arc is NOT listed — and on Arc gas
  is natively USDC anyway.
  - Console checklist (the user does this, not the app):
    1. Console → toggle to mainnet (top-left) → Gas Station section → Sponsorship Policy page.
    2. Create a new policy (or select an existing one). Configure: Policy Name; Network — one network per policy, make one for Arc Mainnet; Default Policy flag — only one default per network, sponsors ANY transaction including wallet creation + contract execution — set this for Arc; Maximum spend per day (USD, optional); Maximum spend per transaction (USD, optional); Maximum operations per day (optional); Blocked addresses (optional). Blank limits = not applied; daily limits reset 00:00 UTC.
    3. Create / Update, then Activate.
    4. Billing: keep a valid credit card on file in the Console billing / settings screen. (The docs do not name the exact navigation for adding the card, so no path is guessed here.)
  - Fee model: 5% of the gas fee, paid by the developer, billed in fiat via credit card. Invoicing: on the 1st of each month OR when accumulated sponsorship reaches $100, whichever first; 7 days to pay; unpaid after 7 days, or +$20 further charges, → ALL Gas Station policies pause (mainnet sponsorship stops). Testnet: Circle auto-creates a default policy on signup — Arc Testnet daily limit $50, sponsored token USDC, no billing.
  - Honest Arc economics: on Arc gas is USDC at ~$0.01/tx, and a user who holds USDC to send already holds gas. Gas Station on Arc therefore saves the user ~$0.01 per tx and only truly matters for a user holding a non-USDC token with zero USDC (e.g. locking STX with no USDC for gas). Sponsorship is real but low-value on Arc; the bigger SCA wins are batching (deferred — see below) and future-proofing, not fee savings. The same facts are on the admin Circle page (briefly) and in `CIRCLE_GAS_STATION` in `apps/admin/src/lib/circle.ts`.
- **Batching: DEFERRED (Item 4).** Batching needs a NEW batch-capable flow, not a tweak to the existing one: per Circle's batching docs, a UCW SCA batch is a `contractExecution` challenge whose `contractAddress` is the wallet's OWN address, `abiFunctionSignature` is `executeBatch((address,uint256,bytes)[])`, and `abiParameters` are the subcall tuples — plus the Worker's `executeContract` allowlist currently refuses any call whose contract is not a registered vault / Gateway contract, so a wallet-self call would need an allowlist change too. The existing approve + lock / approve + deposit flows keep running as two sequential user-approved challenges, which works for SCA (each is its own user operation; the first deploys the wallet). No second challenge system was built in this item; batching (e.g. approve + lock in one user operation) is a follow-up item, and it must be verified live against Circle before being claimed.
- **Gateway deposit-before-signing: VERIFIED + ENFORCED (Item 4).**
  The Gateway burn intent is a typed-data signature, and an SCA
  wallet cannot sign typed data before its first on-chain
  transaction. The ordering in `sendUnifiedBalance`
  (`CircleWalletContext`) is deposit → then sign: the flow reads the
  unified balance FIRST and refuses when the requested amount exceeds
  the available balance — and an available balance can only come
  from a deposit, which is two on-chain transactions (approve +
  deposit) from this wallet. So signing is unreachable before the
  wallet's first on-chain transaction. The refusal is enforced by
  the pure `assertCanSignGatewayBurnIntent` in `src/lib/gateway.ts`
  (unit-tested): an SCA wallet with zero available balance gets
  "Add to your balance first — your wallet needs one transaction
  before it can sign." instead of a cryptic signing failure. Note
  Circle error 155505 ("SCA wallet needs to wait for first-time
  transaction to be queued") also exists for operations queued before
  the first transaction completes — the app's flows already await
  each step's txHash before starting the next, so they do not queue
  on top of an unfinished first transaction.
- **Circle Gateway (unified USDC balance): WIRED (2026-11-29, Item 1).**
  The flow lives in `src/lib/gateway.ts` + the Circle screen
  (`src/app/circle.tsx`, "One balance, every chain" / "Use your
  dollars anywhere") + `CircleWalletContext` (`depositToUnifiedBalance`,
  `sendUnifiedBalance`, `refreshUnifiedBalance`):
  - Deposit: approve(USDC → GatewayWallet) + deposit(USDC, amount) on
    Arc, each a Circle contract-execution challenge approved in the
    PIN UI. A plain transfer to the GatewayWallet is never offered —
    it would not be credited.
  - Unified balance: `POST /v1/balances` on the Gateway API (no key).
    The screen shows available + total; sending spends
    availableBalance only, never totalBalance.
  - Send anywhere (Arc, Ethereum, Base, Polygon, Arbitrum): estimate
    → build the EIP-712 burn intent → sign it in the PIN UI
    (SIGN_TYPED_DATA challenge; the signature lives only in the SDK
    result on the device) → `POST /v1/transfer?enableForwarder=true`
    → poll `GET /v1/transfer/{id}` to finalized / failed / expired.
    The fee comes from `/v1/estimate`; it is waived whenever Arc is
    the source or the destination, so v1 sends (source always Arc)
    are free. No Gateway SDK is used (`@circle-fin/unified-balance-kit`
    has no React Native support) and no new dependency was installed.
  - Withdrawal takes up to 7 days on-chain; v1 does NOT build the
    withdrawal flow, and the screen says so. Verified Arc Mainnet
    addresses (also in `src/lib/circle.ts`): GatewayWallet
  `0x77777777Dcc4d5A8B6E418Fd04D8997ef11000eE`, GatewayMinter
  `0x2222222d7164433c4C09B0b0D809a9b52C04C205`, USDC
  `0x3600000000000000000000000000000000000000` (6 decimals). Testnet
  wallet `0x0077777d7EBA4688BDeF3E311b846F25870A19B9`, minter
  `0x0022222ABE238Cc2C7Bb1f21003F0a260052475B`. Sources: Arc's official
  contract reference (docs.arc.io) + Circle Gateway docs, cross-checked
  live (`GET /v1/info`) 2026-11-29.
- **Default Circle tokens: USDC, EURC, USYC, cirBTC (2026-11-29,
  Item 2).** The shared list lives in `src/lib/circleTokens.ts` and is
  used by BOTH the Circle screen (`src/app/circle.tsx`, "Your tokens")
  and the custodial Arc assets view (`fetchBalances` in
  `src/lib/balances.ts` adds them for `arc-mainnet` only) — one list,
  never duplicated, no hand-added registry rows. All four show by
  default with verified badges, no import needed; balances are read
  live from the Arc RPC, and zero-balance rows show at $0.00 (they are
  pinned rows, never pruned as discovered rows). Verified Arc Mainnet
  addresses (name / symbol / decimals / totalSupply read on-chain via
  eth_call on `https://rpc.mainnet.arc.io`, 2026-11-29):
  - USDC `0x3600000000000000000000000000000000000000`, 6 dec — the Arc
    native gas asset, already the native row (address `''`).
  - EURC `0xbEf5f6d51CB62b58e6A8f77868681825C6fe21c1`, 6 dec, supply
    ~12,498,164. Sources: docs.arc.io contract addresses + Circle docs.
    `0x89B50855Aa3bE2F677cD6303Cec089B5F319D72a` is the Arc TESTNET EURC
    — never use it on mainnet. Logo: Trust Wallet (arc folder) +
    GeckoTerminal (euro-coin).
  - USYC `0x8a5D989Bbb96929F689B0200f435f53dA42bF490`, "US Yield Coin",
    6 dec, totalSupply 0 on Arc (minimal proxy, 183 bytes). LISTING ONLY:
    the balance shows if held, but there is no buy / redeem / yield
    action — that flow is a later, eligibility-gated item. Logo: NONE
    resolves yet (no Trust Wallet logo, no DexScreener pair, no
    GeckoTerminal entry — supply is 0, so no pool exists); it shows the
    letter fallback until a source carries it. No logo URL is invented.
  - cirBTC `0x171A4217b86A807A64eB94757Db6849fb4bDbAA0`, "Circle Wrapped
    Bitcoin", 8 dec, supply ~5,224.32. Logo: GeckoTerminal
    (circle-wrapped-btc).
  Prices: DexScreener first, CoinGecko fallback (`euro-coin`,
  `circle-wrapped-btc`); USYC has no price source yet, so it shows
  "Price unavailable" and contributes $0.
- **ARC — admin-gated, DEFAULT OFF (2026-11-29 correction).** ARC has
  NOT launched. Circle minted 10B ARC at genesis but has not launched
  it publicly; NO contract address is published anywhere authoritative,
  and ARC is not gas (fees stay in USDC). ARC is therefore NOT in the
  default list. The admin Circle page ("Circle Wallets" → "ARC token")
  carries BOTH the toggle and a contract-address field: the admin pastes
  the official ARC contract address (from Circle/Arc docs) when the
  token launches, then switches it on. Stored in D1 `admin_settings`
  (`circle_arc_enabled` / `circle_arc_address`, no new migration —
  same pattern as `smc_dao_wallet`), served to the app via `/api/sync`
  as `circleArcEnabled` / `circleArcAddress`, and applied in the app
  within ~45s (the wallet's sync poll). The app lists ARC only when
  the flag is ON and the address is a valid checksummed address
  (`src/lib/circleTokens.ts`: `isCircleArcListed`); while off, ARC
  does not appear at all. When on with a valid address, ARC appears in
  the Circle wallet's default list with a verified badge, its
  symbol/name/decimals read on-chain (never guessed) — an unreadable
  contract means ARC is not listed. Nothing for the user to do now;
  when ARC launches he pastes the official address + flips the switch.
- **USYC yield — eligibility-gated, honest unavailable state (Item 5,
  2026-11-29).** The deliverable is a gate + an honest unavailable
  state + the admin control — NOT a working yield feature, and it must
  never be described as one.
  - **Eligibility verdict: this user cannot use USYC, and nothing in
    the app can change that.** USYC is shares of the Hashnote
    International Short Duration Yield Fund Ltd. (Cayman mutual fund,
    short-duration US Treasuries), issued/administered by Circle
    International Bermuda Ltd. (BMA-licensed). It is open to
    institutional entities ONLY — non-U.S. persons under Regulation S,
    qualified-purchaser (3(c)(7)) certification, $100,000 minimum —
    and only wallets allowlisted via the Entitlements contract can
    hold, transfer, subscribe or redeem it; a non-allowlisted
    wallet's transfers and Teller calls revert on-chain. The app
    owner is an individual with no qualified-purchaser status, no
    Circle Mint / Hashnote onboarding and no allowlisted wallet, so
    there is no subscribe/redeem flow that could succeed for him.
    What would have to change: an institutional entity that is a
    non-US person, qualified-purchaser certification, Circle Mint
    onboarding (or Hashnote's onboarding portal, KYC/AML, typically
    3–7 business days, ~24h for existing Mint clients), $100k
    minimum, then wallet allowlisting — all outside the app, in
    Console / the fund's portal, not in Stelix.
  - **Gate: admin-flag-only, DEFAULT OFF.** `circle_usyc_yield_enabled`
    in D1 `admin_settings` (same pattern as the ARC gate, no new
    migration), served via `/api/sync` as `circleUsycYieldEnabled`,
    parsed by `parseCircleUsycYieldGate` in `src/lib/circleTokens.ts`
    and plumbed through AppContext + CircleWalletContext to
    `src/app/circle.tsx`. The yield section renders ONLY when the flag
    is on. It is admin-flag-only because **no on-chain eligibility
    check could be verified**: the Arc docs, Circle's USYC docs and
    Hashnote's USYC docs list the Entitlements contract address only
    — none publishes its ABI or a view function — and the Arc
    explorer's contract-ABI API returned HTTP 403 when queried
    2026-11-29. Calling an unverified selector would be guessing at
    a permissioned contract. The flag-on section therefore shows the
    honest unavailable state (copy in `USYC_YIELD_UNAVAILABLE_TITLE` /
    `USYC_YIELD_UNAVAILABLE_BODY`): institutional-only, $100,000
    minimum, wallet not confirmed approved, no buying/redeeming in
    the app, no yield shown. Flag off shows nothing new — the USYC row
    keeps its item-2 "not available yet" note.
  - **No yield display — deliberately.** The Oracle streams price/yield,
    but its read method/decimals were not verifiable from any
    authoritative source (address-only in the docs; a third-party
    adapter calls it "Chainlink-compatible", which is not verification),
    so NOTHING about yield is shown. Never fake an APY, rate or
    balance — the no-fake-data test in `circleTokens.test.ts` pins that
    the unavailable copy contains no percentage and no "APY".
  - **No subscribe/redeem flow — deliberately.** The write path IS
    verified (Circle's own quickstart: Teller
    `deposit(uint256 _assets, address _receiver)` /
    `redeem(uint256 _shares, address _receiver, address _account)`,
    ERC-4626-style, USDC in / USYC out and back, on Arc Mainnet
    `0x51A8CE47dC08ba5CD19c7aa84EA6fD6664f60f9b`), and the interface is
    documented in `src/lib/circleTokens.ts` for a future build — but
    building it now would be a dead button: a non-allowlisted wallet's
    deposit/redeem reverts. If an eligible institution's allowlisted
    wallet is ever in use, the flow is approve(USDC → Teller) +
    deposit / approve(USYC → Teller) + redeem as Circle
    `executeContract` challenges, with the Worker's allowlist extended
    to the Teller. Fees for reference (Circle docs): 0.04% subscribe,
    0.03% redeem, waived on combined daily volume ≤ $1M, plus 10%
    performance fee on yield; redemption is on-chain via the Teller in
    real time within instant-redemption capacity, otherwise T+0/T+1.
  - **Verified Arc Mainnet addresses** (Arc docs + Hashnote docs,
    2026-11-29; pinned by tests): USYC
    `0x8a5D989Bbb96929F689B0200f435f53dA42bF490`, Teller
    `0x51A8CE47dC08ba5CD19c7aa84EA6fD6664f60f9b`, Oracle
    `0x4BC8d5aCD3d040d2903dD9C5B7048520c6ff537A`, Entitlements
    `0xb69ecb156Dc0028198028c501340d5367845ca72`. Admin Circle page
    ("USYC yield") carries the switch with the same honest copy;
    `GET/POST /api/admin/circle-usyc-yield` (admin session) saves it
    and bumps the sync version.
- **The session gap (found + fixed 2026-11-29, Gateway Item 1).**
  Ground truth, read from the actual code: `POST /api/circle/users`
  NEVER returned a session — only `{ ok, userId, circleUserId, email }`
  — while the mobile client posted `{}` (no userId at all) and expected
  `{ userId, userToken, encryptionKey }` back. The Worker minted the
  user token server-side (`POST /v1/w3s/users/token`) for challenges
  and never returned it. Worse, every `/api/circle/*` route sat below
  the admin-session gate, so the wallet (no admin cookie) got 401 on
  every Circle call. Fixed: new `POST /api/circle/session` returns a
  fresh `{ userToken, encryptionKey }` for the mapped Circle user; the
  mobile client now sends its device UUID userId (generated once,
  persisted in kv) to `/api/circle/users` then `/api/circle/session`,
  and refreshes the 60-minute token after 50 minutes; the
  `/api/circle/*` routes are public device-keyed routes (same model as
  `/api/launches`, `/api/chains`, `/api/push/register`). Also fixed
  while there: the mobile UPPER_SNAKE challenge types never matched
  the Worker's camelCase ones (and the Worker had no PIN-setup type),
  so `createCircleChallenge` now translates (`SET_PIN` → `initialize`,
  `CREATE_WALLET` → `createWallet`, `TRANSFER` → `transfer`,
  `CONTRACT_EXECUTION` → `executeContract`,
  `SIGN_TYPED_DATA` → `signTypedData`); `parseCircleChallenge` no
  longer silently maps an unknown type to `CREATE_WALLET` (it returns
  null); and the Worker `executeContract` guard — which refused every
  approve, including the lock flow's own — is now an allowlist
  (registered vault, Arc-USDC approve to a vault or the Gateway
  deposit contract, deposit on the Gateway deposit contract).
- **CCTP stays in the custodial wallet only.** It is NOT in the
  Circle wallet.
- **PIN / email OTP / social**: the Circle SDK UI handles PIN setup and
  per-transaction approval (`sdk.execute(userToken, encryptionKey,
  [challengeId])`). The app never sees or stores the PIN.
- **Social login / email OTP (Item 3, 2026-11-29).** Sign-in methods are
  config-driven, NOT probed: no SDK call or Circle API reports which
  auth methods are enabled in Console, so the admin sets
  `authMethods` flags by hand on the admin Circle page ("Sign-in
  methods") to mirror exactly what is enabled in Circle Console →
  Wallets → User-Controlled → Configurator → Authentication Methods.
  The wallet renders ONLY those buttons; PIN stays the default. On
  Circle error 155720 (socialLoginFailed) / 155721 (loginInfoMissing)
  the wallet hides that method for the session instead of retrying.
  Flow: SDK device id → Worker device-token endpoint (API-key-gated)
  → `sdk.performLogin(provider, deviceToken, deviceEncryptionKey)` for
  Google / Apple / Facebook, or `sdk.verifyOTP(code, deviceToken,
  deviceEncryptionKey)` for email — the app collects the 6-digit code
  and passes it (explicit-code path: the native bridge forwards the
  code straight to Circle's native verifyOTP with no OTP-input UI of
  its own — verified in the installed 2.2.9 Android .kt / iOS .swift).
  The LoginResult's 14-day userToken + encryptionKey + refreshToken
  live in memory only; the provider refreshes after 13 days via POST
  /api/circle/session/refresh, or the user signs in again. No SET_PIN
  challenge is needed for social/email users, and `execute()` works
  identically once the session exists. Mapping: social/email users
  have no pre-registered external userId, so POST /api/circle/users
  is bypassed — challenges and wallet listing resolve by the login
  session's userToken instead (the token itself identifies the user
  to Circle); the app's `social:<provider>:<uuid>` / `email:<address>`
  key is only a local label + audit-trail value. Circle's own user id
  for these users is never exposed by the login result and is never
  stored anywhere.
- **Native setup for social login (user must supply — none of these
  files can be created here):** Google — Firebase project, Android
  app (`google-services.json` → `prebuild-sync-src/android/app/`) +
  iOS app (`GoogleService-Info.plist` → `prebuild-sync-src/ios/Stelix/`,
  CLIENT_ID via `IOS_GOOGLE_CLIENT_ID` at prebuild, or the plugin
  reads it from env); enable Google under Firebase Authentication →
  Sign-in method; copy the Web client ID into Circle Console → Social
  Logins → Google. Apple — register a Services ID at
  developer.apple.com; Console → Social Logins → Apple with the
  Service ID (entitlements plugin in app.json; Android
  `appAuthRedirectScheme` defaults to the app scheme `stelix`). Facebook
  — Meta for Developers app with iOS + Android platforms; App ID +
  Client Token via `FACEBOOK_APP_ID` / `FACEBOOK_CLIENT_TOKEN` at
  prebuild; Console → Social Logins → Facebook with the App ID(s).
  Email OTP — no provider account, no native config, no app.json
  change; Console → Authentication Methods → Email → enable + your own
  SMTP provider (Circle does not send the email). Any social-login
  addition needs a fresh prebuild / EAS build. `app.json` already
  carries the Circle SDK's `apple-signin-entitlements` +
  `infoplist-config` plugins and the local
  `./plugins/withCircleSocialLogin` (Google Services Gradle plugin
  when google-services.json exists, Facebook strings.xml +
  AppDelegate.swift FBSDK wiring when FACEBOOK_APP_ID is set,
  appAuthRedirectScheme always); all three are no-ops until their
  setup exists. `google-services.json` / `GoogleService-Info.plist`
  are gitignored — never commit them.
- **Session secrets**: `userToken` + `encryptionKey` live in memory only
  (`CircleWalletContext` ref/state). Only wallet id + address are
  persisted (kv `stelix.circle.wallets.v1`); balances are always read
  live from the Arc RPC.

## Files

- `src/lib/circle.ts` — config, gating, lazy SDK loader (real dynamic
  import, restored 2026-11-29), admin-Worker API client (users,
  session, challenges, wallets, transactions, config), challenge
  payload builders, device UUID user id, verified Gateway addresses.
  No static import of the SDK or expo-constants anywhere in this file.
- `src/lib/gateway.ts` — Circle Gateway (unified USDC balance): verified
  chain/domain/address table, EIP-712 burn-intent builder, Gateway API
  client (balances / estimate / transfer / status, no key), deposit
  step builder (approve + deposit). Pure functions, unit-tested.
- `src/lib/circleVault.ts` — builds the approve + `createLock`
  contract-execution steps for StelixVault. Refuses honestly when no
  vault is deployed (today: always) or the chain is not Arc.
- `src/lib/circleTokens.ts` — the shared Circle default-token list
  (USDC / EURC / USYC / cirBTC, verified Arc Mainnet addresses) + the
  admin-gated ARC switch (toggle + contract address, served via
  /api/sync). Consumed by `fetchBalances` (custodial Arc view) and the
  Circle screen — the single source of truth for these tokens.
- `src/store/CircleWalletContext.tsx` — provider: status, user session,
  wallets, PIN setup, wallet creation, USDC send, vault lock. The
  backend config probe gates `ready`: if the admin says Circle is not
  set up, status becomes `not-configured` even with an App ID + SDK.
  It also carries the ARC gate (`circleArc`, from /api/sync) for the
  Circle screen's default list.
- `src/app/circle.tsx` — Circle Arc wallet screen: status, create
  wallet, PIN setup, address + live token list (USDC, EURC, USYC,
  cirBTC by default, ARC only when the admin gate allows it — see the
  token section above) with verified badges and logos, Send USDC.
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
- `plugins/withCircleSocialLogin.js` + `plugins/circleSocialTransforms.js`
  (Item 3) — local config plugin: Google Services Gradle plugin when
  `prebuild-sync-src/android/app/google-services.json` exists, Facebook
  strings.xml + AppDelegate.swift FBSDK wiring when FACEBOOK_APP_ID is
  set, `appAuthRedirectScheme` (default `stelix`) always. The
  transforms are pure and unit-tested
  (`src/lib/__tests__/circleSocialPlugin.test.ts`); the plugin itself
  is validated by `npx expo config` resolving. The AppDelegate patch
  is a best-effort string patch — it logs a warning and leaves the file
  untouched when the generated file does not match the expected shape,
  so verify the FBSDK wiring at the first prebuild.
- `prebuild-sync-src/android/build.gradle` — carries the Google
  Services classpath (`com.google.gms:google-services:4.4.2`); it is
  only *applied* when google-services.json exists (see the plugin).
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
