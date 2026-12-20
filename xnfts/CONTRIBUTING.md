# Submitting an xNFT to Swig Wallet (lping)

Add your live `https://` app to the open xNFT launcher (`/xnfts/registry.json`) in **one pull request**. Every entry is validated automatically against `/xnfts/xnft.schema.json` and `scripts/validate-xnfts.mjs`.

## Free-Market Governance (Zero Editorial Gate)
There is **no editorial approval gate** to list an app or launch one inside Swig Wallet:
- **Any schema-valid PR is accepted** (automated validation checks JSON schema, valid `https://` origin, and base58 pubkeys only).
- **Load any URL directly:** Users can paste any `https://` URL or `*.xnft.json` manifest URL straight into the **`+ Load any URL`** bar in `xNFTs` (launches with an `UNLISTED · Free-market` pill and the exact same pre-sign simulation & Auto-Approve safety net).
- **Permissionless on-chain trust:** Rankings and reviews are governed by Coral's live on-chain `create_review` instruction (`xnft5aaToUM4UFETUQfj7NUDUBdvYHTVhNFThEYTm55`), PDA `["review", xnft, author]`, rating `1–5`, with owner self-review prevented via master token.

## Quick Start
1. Copy `/xnfts/templates/example-xnft.json` into `/xnfts/registry.json`.
2. Fill in your live `https://` origin, icon monogram (`1–4` chars), hex `accentColor`, and category.
3. Run `npm run validate:xnfts && npm test` locally.
4. Open a PR at [staccDOTsol/xnft-v1](https://github.com/staccDOTsol/xnft-v1) (public GPL-3.0 fork with `@lping/xnft` TS, `lping-xnft` Python, and `lping-xnft` Rust crate) using `.github/PULL_REQUEST_TEMPLATE.md`.

## Coral xNFT Manifest Compatibility
Each registry entry also ships a Coral `AppBuildJsonManifestSchema`-compatible manifest at `/xnfts/manifests/<id>.xnft.json` (targeting live mainnet xNFT program `xnft5aaToUM4UFETUQfj7NUDUBdvYHTVhNFThEYTm55`, `kind: "app"`, `storage: "https"`, `entrypoints.default.web`, `icon.md`, `programIds`).

## Embedding & Wallet Bridge
- **Allow embedding:** Set `embeddable: true` **only** if your origin sends no `X-Frame-Options: DENY/SAMEORIGIN` and no blocking `Content-Security-Policy: frame-ancestors 'none'`. Otherwise set `embeddable: false` and explain why in `embedNote`.
- **Wallet Standard (`0x81` TransactionV1):** Inside the MV3 extension popup, `inpage.js` injects `"Swig LPING"` into every `https://` frame (`all_frames: true`) advertising:
  - `standard:connect`, `standard:disconnect`, `standard:events`
  - `solana:signMessage`, `solana:signTransaction`, `solana:signAllTransactions`, `solana:signAndSendTransaction`
  - **`solana:signTransactionV1`**, **`solana:signAndSendTransactionV1`**
- **PWA iframe `postMessage` bridge:** When hosted inside `wallet.lping.fun`, post strictly to `window.parent` with `{ channel: "swig-lping-wallet-v1", direction: "page-to-ext", id, method, params }`. The wallet validates `event.source === iframe.contentWindow && event.origin === app.origin` before routing to `ApprovalView` (with live simulation + Universal Auto-Save preview).

## Security Checklist
- `origin` MUST be `https://` with zero path/query (`https://app.example.com`).
- `programIds` MUST be real base58 32-byte mainnet executable Solana program IDs; leave `[]` and `verifiedPrograms: false` for read/x402 apps.
- Never claim `verifiedPrograms: true` with an empty `programIds` list.
- `solRecurringCapLamports` defaults to `<= 5_000_000_000` (`5 SOL / window`). Higher caps require manual reviewer sign-off.
- Zero `javascript:` / `data:` URLs, zero custody of user seed phrases, zero obfuscated drainer scripts.

## Live Registry Endpoints
- Registry JSON: `/xnfts/registry.json` (API alias: `/api/xnfts`)
- JSON Schema: `/xnfts/xnft.schema.json`
- Starter template: `/xnfts/templates/example-xnft.json`
- Guide: `/xnfts/CONTRIBUTING.md`
