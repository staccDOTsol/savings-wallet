# Store Submission Pack — Swig Wallet (lping) v1.0.0

Both browser extension packages are **store-validated** from one shared `src/extension/` codebase:

| Target | Built Folder | Upload Archive | Size |
|---|---|---|---|
| **Chrome / Brave / Edge (MV3)** | `dist-ext-chrome/` | `public/swig-lping-wallet-chrome-brave-mv3.zip` | `313.8 KB` |
| **Firefox Desktop & Android (MV3)** | `dist-ext-firefox/` | `public/swig-lping-wallet-firefox-mv3.zip` | `313.9 KB` |
| **Mozilla AMO Source Archive** *(bundled JS review)* | project root | `public/swig-lping-wallet-source.zip` | `145.3 KB` |

## Validation Summary
- `npm run typecheck`: **0 errors**
- `npm test`: **18/18 pass**
- `npx --yes addons-linter dist-ext-firefox`: **0 errors, 0 notices, 2 upstream React 19 warnings**
  - Fixed: removed invalid `"windows"` permission from both manifests (`permissions: ["storage"]` only).
  - Fixed: added `browser_specific_settings.gecko.data_collection_permissions: { required: ["none"] }`.
  - Fixed: bumped `gecko.strict_min_version` to `"140.0"` and `gecko_android.strict_min_version` to `"142.0"`.
  - Remaining 2 warnings (`UNSAFE_VAR_ASSIGNMENT` at `assets/popup-*.js:49:1826` and `:49:4744`): standard React 19 internal `dangerouslySetInnerHTML` implementation (`d?.__html!==s&&(t.innerHTML=s)`). `src/` contains **0** uses of `innerHTML`, `outerHTML`, `dangerouslySetInnerHTML`, `document.write`, or `eval`.
- Manifest limits:
  - `name`: `Swig Wallet (lping)` (19 / 75 chars)
  - `description`: `Non-custodial Solana smart wallet backed by Swig (swigypWH…) with native SIMD-0385 TransactionV1 (0x81) Wallet Standard signing.` (128 / 132 chars)
  - Icons: PNG `16×16`, `32×32`, `48×48`, `128×128` (`#0A0D12` + `#A3E635`).

## Store Listing Copy (Chrome Web Store & Mozilla Add-ons)
- **Title:** `Swig Wallet (lping)`
- **Category:**
  - Chrome Web Store: `Productivity` -> `Tools` (or `Workflow & Planning`)
  - Mozilla AMO: `Other` / `Privacy & Security`
- **Homepage URL:** `https://wallet.lping.fun`
- **Privacy Policy URL:** `https://wallet.lping.fun/privacy`
- **Support URL:** `https://lping.fun`
- **Summary (≤ 132 chars):**
  > Non-custodial Solana smart wallet backed by Swig (swigypWH…) with native SIMD-0385 TransactionV1 (0x81) Wallet Standard signing.
- **Full Description:**
  > Swig Wallet (lping Edition) is a non-custodial Solana smart wallet built directly on the audited mainnet Swig program (`swigypWHEksbC64pWKwah1WTeh9JXwx8H1rJHLdbQMB`).
  >
  > - **Local Encrypted Vault:** Keys are encrypted locally with Web Crypto AES-256-GCM + PBKDF2-SHA256 (600,000 iterations, random 16B salt + 12B IV). Raw secret keys are never persisted in plaintext and never leave your device.
  > - **Native TransactionV1 (`0x81`) Wallet Standard:** Registers `"Swig LPING"` via Wallet Standard with `solana:signTransactionV1` and `solana:signAndSendTransactionV1` alongside `v0 (0x80)` and legacy transactions. Preserves ephemeral signer slots intact.
  > - **Pre-Sign Simulation:** Simulates transactions against Solana RPC before signing, showing lamport deltas, SPL/Token-2022 balance changes, invoked programs, CU consumed, and risk warnings.
  > - **On-Chain Policy Rules:** View and manage Swig roles, recurring spend caps, program allowlists, and session expirations directly on Solana.
  > - **Universal Auto-Save (Optional, Transparent):** Shows exact decoded IN/OUT deltas beside Approve & Sign with adjustable 0–255 bps lock sliders (default 0.45% IN / 0.45% OUT, 90% user / 10% 331n via `ETZVHjJs`).
  > - **Sim-Gated Auto-Approve (Off by Default):** Opt-in per origin on the first transaction; never skips RPC simulation and always forces popup approval on failed sims, warnings, or outflows above your per-tx cap (default 0.1 SOL).
  > - **Read-Only Squads Inspector:** Live mainnet verification of Squads Smart Account (`SMRTzfY6…`) ownership.
  > - **Zero Telemetry:** No analytics, no ads, no tracking, no remote code execution.

## Permission Justifications (for CWS / AMO Review Form)
| Permission | Justification |
|---|---|
| `storage` | Stores the user's AES-256-GCM encrypted wallet vault ciphertext, user-configured RPC URL, connected dApp origin list, module toggles, and optional per-origin auto-approve caps locally on the device. |
| `host_permissions`: `https://*/*`, `http://localhost/*`, `http://127.0.0.1/*` | Injects the Wallet Standard provider (`inpage.js`) so Solana dApps the user visits can discover `"Swig LPING"` and request explicit user-approved signatures, and submits RPC calls (`simulateTransaction`, `sendTransaction`, `getAccountInfo`) to the user's configured Solana RPC endpoint. |
| `content_scripts`: `content.js` | Bridges origin- and source-verified `window.postMessage` Wallet Standard requests between the active web page and the extension background worker. |
| `web_accessible_resources`: `inpage.js` | Loaded into the page MAIN world at `document_start` to register `"Swig LPING"` on the standard `wallet-standard:*` events. |

## Data Usage / Privacy Disclosures
- **Data collected:** None (`data_collection_permissions.required: ["none"]`).
- **Remote code:** None. All JavaScript is bundled locally in the extension archive (`script-src 'self'; object-src 'self';`).
- **External network calls:** Strictly Solana JSON-RPC requests (`publicnode.com` / `api.mainnet.solana.com` / custom user RPC) and public `jup.lping.fun` quote/build/state endpoints when the user explicitly previews a swap/Auto-Save lock.

## Screenshot Specs (ready under `shots/`)
- **Chrome Web Store:** `1280×800` or `640×400` PNG (RGB, no alpha), 1–5 screenshots (use desktop Home, Rules, Approval `0x81` w/ Auto-Save, Modules N×N drawer, Popup).
- **Mozilla AMO:** PNG screenshots (`wallet-popup.png`, `wallet-approval.png`, `wallet-desktop-home.png`, `wallet-desktop-rules.png`).

## Reproducible Build Instructions (for AMO Reviewers)
```bash
npm ci --ignore-scripts
npm run build:popup
node scripts/build-ext.mjs
# Outputs:
#   dist-ext-chrome/
#   dist-ext-firefox/
#   public/swig-lping-wallet-chrome-brave-mv3.zip
#   public/swig-lping-wallet-firefox-mv3.zip
#   public/swig-lping-wallet-source.zip
```
- `.npmrc` sets `ignore-scripts=true` so plain `npm ci` also skips optional native compilation (`jayson` -> `utf-8-validate` via `node-gyp-build`, which is unused in browser bundles and fails when `make` is absent). `esbuild` runs using its prebuilt optional platform binary.
- `scripts/build-ext.mjs` uses a built-in pure-Node deterministic ZIP writer (no external `zip` binary needed).
- Verified in a clean Ubuntu `24.04` (ARM64) container with Node `24.14.0` and npm `11.9.0` (no `make`, no `zip`).

## 1-Command Upload / Signing (once credentials are set)
**Firefox (AMO unlisted or listed):**
```bash
# Create API key at https://addons.mozilla.org/developers/addon/api/key/
npx --yes web-ext sign \
  --source-dir dist-ext-firefox \
  --artifacts-dir ./signed-amo \
  --channel listed \
  --api-key "$AMO_JWT_ISSUER" \
  --api-secret "$AMO_JWT_SECRET"
```
*(When uploading via AMO web UI instead, upload `public/swig-lping-wallet-firefox-mv3.zip` as the add-on and `public/swig-lping-wallet-source.zip` as the source code archive.)*

**Chrome Web Store:**
```bash
# Upload public/swig-lping-wallet-chrome-brave-mv3.zip at
# https://chrome.google.com/webstore/devconsole
# Or automate via chrome-webstore-upload-cli:
npx --yes chrome-webstore-upload-cli upload \
  --source public/swig-lping-wallet-chrome-brave-mv3.zip \
  --extension-id "$CWS_EXTENSION_ID" \
  --client-id "$CWS_CLIENT_ID" \
  --client-secret "$CWS_CLIENT_SECRET" \
  --refresh-token "$CWS_REFRESH_TOKEN"
```
