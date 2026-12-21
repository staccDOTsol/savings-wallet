const SITE_URL = "https://wallet.lping.fun";
const SWIG_PROGRAM_ID = "swigypWHEksbC64pWKwah1WTeh9JXwx8H1rJHLdbQMB";
const LP_ZAP_PROGRAM = "ETZVHjJsKTN6xdByfuEmaNmxmYDzpp8LmiTzpNqX4AnQ";
const ORCA_AUTHORITY = "12Nqk2jyA3XNe3rPxAaLFixytmohnMrBfCsdwrCfWNm2";
const WHIRLPOOL_PROGRAM = "whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc";
const HOLOSOL_TREASURY = "EimgziyPcdpPeQArPdAf1FBLh8G4Mtw8payWdEaXn7cv";
const TOROSOL_MINT = "Gmd2K22WVRjhMH7eFfAWNa2y782zKSgHcgd8Gd457Mzt";
const WSOL_MINT = "So11111111111111111111111111111111111111112";
const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const RAKE_VAULT_POSITIONS = [
  "GsAC2zxDkgF7vdC3A3QhomS62Wq4CzzLVmN8TDdqMRMc",
  "E8SQ11n6yWEbnaMQQ1tZ8GUq56iovWra5pmYTnnPiBbj",
] as const;
const RPC_FAILOVERS = [
  "https://solana-rpc.publicnode.com",
  "https://api.mainnet.solana.com",
  "https://api.mainnet-beta.solana.com",
] as const;
const MINT_DECIMALS: Record<string, number> = {
  [WSOL_MINT]: 9,
  [TOROSOL_MINT]: 9,
  [USDC_MINT]: 6,
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: 6,
  JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN: 6,
  DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263: 5,
  EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm: 6,
  "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R": 6,
  orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE: 6,
};

interface JupLockRow {
  wallet?: string;
  inMint?: string;
  outMint?: string;
  inLockAtomic?: string;
  outLockAtomic?: string;
  usdLocked?: number;
}

interface JupStateResp {
  prices?: Record<string, number>;
  hub?: {
    totalLockedUsd?: number;
    totalLocks?: number;
    uniqueSavers?: number;
    recentLocks?: JupLockRow[];
    leaderboard?: Array<{ wallet?: string; usdLocked?: number; lockCount?: number }>;
  };
}

function readU64Le(bytes: Uint8Array, offset: number): bigint {
  let out = 0n;
  for (let i = 7; i >= 0; i--) {
    out = (out << 8n) | BigInt(bytes[offset + i]);
  }
  return out;
}

function decodeBase64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function fetchRakeVaultFeesUsd(solPrice: number, usdcPrice: number): Promise<number> {
  const body = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "getMultipleAccounts",
    params: [RAKE_VAULT_POSITIONS, { encoding: "base64", commitment: "confirmed" }],
  });
  for (const rpc of RPC_FAILOVERS) {
    try {
      const r = await fetch(rpc, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      });
      if (!r.ok) continue;
      const json = (await r.json()) as {
        result?: { value?: Array<{ owner?: string; data?: [string, string] } | null> };
      };
      const vals = json.result?.value;
      if (!Array.isArray(vals)) continue;
      let feeA = 0n;
      let feeB = 0n;
      for (const acc of vals) {
        if (!acc || acc.owner !== WHIRLPOOL_PROGRAM || !acc.data?.[0]) continue;
        const buf = decodeBase64ToBytes(acc.data[0]);
        if (buf.length < 216) continue;
        feeA += readU64Le(buf, 112);
        feeB += readU64Le(buf, 136);
      }
      return (Number(feeA) / 1e9) * solPrice + (Number(feeB) / 1e6) * usdcPrice;
    } catch {
      // try next failover RPC
    }
  }
  return 0;
}

function computeLockGroupMetrics(
  rows: JupLockRow[],
  fallbackCostUsd: number,
  fallbackLockCount: number,
  prices: Record<string, number>,
  yieldedUsd: number,
  paidUsd: number,
) {
  let savedCostUsd = 0;
  let savedLiveUsd = 0;
  for (const row of rows) {
    const cost = typeof row.usdLocked === "number" && Number.isFinite(row.usdLocked) ? row.usdLocked : 0;
    savedCostUsd += cost;
    const inMint = row.inMint ?? "";
    const outMint = row.outMint ?? "";
    const inDec = MINT_DECIMALS[inMint] ?? 6;
    const outDec = MINT_DECIMALS[outMint] ?? 6;
    const inAtomic = Number(row.inLockAtomic ?? "0");
    const outAtomic = Number(row.outLockAtomic ?? "0");
    const inP = prices[inMint];
    const outP = prices[outMint];
    let rowLive = 0;
    let pricedAny = false;
    if (Number.isFinite(inAtomic) && inAtomic > 0 && typeof inP === "number" && inP > 0) {
      rowLive += (inAtomic / 10 ** inDec) * inP;
      pricedAny = true;
    }
    if (Number.isFinite(outAtomic) && outAtomic > 0 && typeof outP === "number" && outP > 0) {
      rowLive += (outAtomic / 10 ** outDec) * outP;
      pricedAny = true;
    }
    savedLiveUsd += pricedAny ? rowLive : cost;
  }
  if (rows.length === 0 && fallbackCostUsd > 0) {
    savedCostUsd = fallbackCostUsd;
    savedLiveUsd = fallbackCostUsd;
  }
  const lockCount = Math.max(rows.length, fallbackLockCount);
  const upnlUsd = savedLiveUsd - savedCostUsd;
  const upnlPct = savedCostUsd > 0 ? (upnlUsd / savedCostUsd) * 100 : 0;
  const totalEarnedUsd = yieldedUsd + paidUsd + upnlUsd;
  const totalEarnedPct = savedCostUsd > 0 ? (totalEarnedUsd / savedCostUsd) * 100 : 0;
  const round6 = (n: number) => Math.round(n * 1e6) / 1e6;
  const round2 = (n: number) => Math.round(n * 100) / 100;
  return {
    lockCount,
    savedCostUsd: round6(savedCostUsd),
    savedLiveUsd: round6(savedLiveUsd),
    yieldedUsd: round6(yieldedUsd),
    paidUsd: round6(paidUsd),
    upnlUsd: round6(upnlUsd),
    upnlPct: round2(upnlPct),
    totalEarnedUsd: round6(totalEarnedUsd),
    totalEarnedPct: round2(totalEarnedPct),
  };
}

interface Env {
  ASSETS: { fetch(request: Request): Promise<Response> };
  SITE_URL?: string;
}

const BASE_HEADERS: Record<string, string> = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "x-frame-options": "DENY",
};

const CORS_HEADERS: Record<string, string> = {
  ...BASE_HEADERS,
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, HEAD, OPTIONS",
  "access-control-allow-headers": "content-type, accept",
};

function discoveryLinkHeader(origin: string): string {
  return [
    `<${origin}/.well-known/api-catalog>; rel="api-catalog"`,
    `<${origin}/.well-known/agent-card.json>; rel="https://a2a-protocol.org/rel/agent-card"`,
    `<${origin}/.well-known/mcp.json>; rel="https://modelcontextprotocol.io/rel/server"`,
    `<${origin}/.well-known/x402.json>; rel="payment"`,
    `<${origin}/openapi.json>; rel="service-desc"`,
    `<${origin}/llms.txt>; rel="describedby"`,
  ].join(", ");
}

function jsonResponse(data: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      ...CORS_HEADERS,
      "content-type": "application/json; charset=utf-8",
      "cache-control": "public, max-age=300",
      ...extraHeaders,
    },
  });
}

function textResponse(body: string, contentType: string, extraHeaders?: Record<string, string>): Response {
  return new Response(body, {
    status: 200,
    headers: {
      ...CORS_HEADERS,
      "content-type": `${contentType}; charset=utf-8`,
      "cache-control": "public, max-age=300",
      ...extraHeaders,
    },
  });
}

function renderLlmsTxt(origin: string, full: boolean): string {
  const core = `# Savings Wallet (${origin})

> Non-custodial Solana smart wallet powered by the audited Swig mainnet program (\`${SWIG_PROGRAM_ID}\`, \`@swig-wallet/classic\` 3.0.0) with native SIMD-0385 \`TransactionV1 (0x81)\` signing, \`TransactionV0 (0x80)\`, Legacy tx support, local AES-256-GCM vault (PBKDF2-SHA256 600,000 iterations), WebAuthn secp256r1 passkeys, recurring spend limits, and live pre-sign balance-delta simulation.

## Surfaces
- Web PWA: ${origin}
- Chrome / Brave MV3 Extension: ${origin}/swig-lping-wallet-chrome-brave-mv3.zip
- Firefox MV3 Extension: ${origin}/swig-lping-wallet-firefox-mv3.zip
- Sibling apps: https://jup.lping.fun | https://vault.lping.fun | https://arena.lping.fun | https://lping.fun
- Ecosystem: https://holosol.xyz | https://torosol.fun

## Verified On-Chain Addresses
- Swig Smart Wallet Program: \`${SWIG_PROGRAM_ID}\`
- \`lp-zap\` Swap & Lock Program: \`${LP_ZAP_PROGRAM}\`
- Orca Whirlpools Program: \`${WHIRLPOOL_PROGRAM}\`
- Orca Fee Authority (\`12Nq\`): \`${ORCA_AUTHORITY}\`
- \`toroSOL\` Token-2022 Mint: \`${TOROSOL_MINT}\`
- Holosol x402 Solana Treasury: \`${HOLOSOL_TREASURY}\`

## Wallet Standard Features (MV3 Extension)
- \`standard:connect\`, \`standard:disconnect\`, \`standard:events\`
- \`solana:signMessage\`, \`solana:signTransaction\`, \`solana:signAndSendTransaction\`, \`solana:signAllTransactions\`
- \`solana:signTransactionV1\`, \`solana:signAndSendTransactionV1\` (native \`0x81\` TransactionV1 up to 4,096 B)

## Discovery & Machine Endpoints
- \`GET ${origin}/health\` — service health & verified constants
- \`GET ${origin}/llms.txt\` / \`${origin}/llms-full.txt\` — LLM summary & full spec
- \`GET ${origin}/.well-known/x402.json\` — x402 v2 payment/RPC info
- \`GET ${origin}/.well-known/agent-card.json\` — A2A Agent Card
- \`GET ${origin}/.well-known/mcp.json\` — MCP capability descriptor
- \`GET ${origin}/.well-known/api-catalog\` — RFC 9727 linkset+json catalog
- \`GET ${origin}/openapi.json\` — OpenAPI 3.1 document
- \`GET ${origin}/swig-lping-wallet-chrome-brave-mv3.zip\` — Chrome / Brave Load-Unpacked MV3 archive
- \`GET ${origin}/swig-lping-wallet-firefox-mv3.zip\` — Firefox MV3 Add-on archive
- \`GET ${origin}/swig-lping-wallet-mv3.zip\` — alias to Chrome / Brave MV3 archive
`;
  if (!full) return core;
  return `${core}
## Security Model
- Zero homemade custody program — every on-chain rule (spend caps, program allowlists, expiry slots, passkey authorities) is enforced strictly by \`${SWIG_PROGRAM_ID}\`.
- Local key vault uses Web Crypto API AES-256-GCM with PBKDF2-SHA256 (\`600,000\` iterations, random 16B salt + 12B IV). Raw secret keys are never persisted in plaintext.
- Pre-sign simulator executes real RPC \`simulateTransaction\` (\`sigVerify: false\`, \`replaceRecentBlockhash: true\`, \`loadedAccountsDataSizeLimit: 67108864\` on \`0x81\`) to preview exact SOL/SPL/T22 balance deltas and invoked programs before approval.
- Ephemeral signatures on \`TransactionV1 (0x81)\` (such as new Orca position NFT mint keypairs) are preserved byte-for-byte when the wallet writes its Ed25519 signature into \`wire[msgEnd + signerIdx * 64]\`.

## Policy Presets
1. \`0.1 SOL / 24h\` — recurring SOL spend limit managed on-chain by Swig.
2. \`Swap & Lock Only\` — allowlists \`${LP_ZAP_PROGRAM}\`, \`${WHIRLPOOL_PROGRAM}\`, and Jupiter v6 program.
3. \`24h Session Key\` — delegated Ed25519 authority with bounded slot expiry.
`;
}

function buildX402(origin: string) {
  return {
    x402Version: 2,
    service: "lping-wallet",
    url: origin,
    description:
      "Swig smart wallet PWA + MV3 extension for Solana with native TransactionV1 (0x81) signing. Free wallet shell; downstream swaps on jup/vault/arena.lping.fun fund pooled Holosol RPC.",
    network: "solana:mainnet-beta",
    treasury: HOLOSOL_TREASURY,
    rpcClaimEndpoint: "https://holosol.xyz/x402/claim",
    relatedServices: {
      jup: "https://jup.lping.fun/.well-known/x402.json",
      vault: "https://vault.lping.fun/.well-known/x402.json",
      arena: "https://arena.lping.fun/.well-known/x402.json",
      holosol: "https://holosol.xyz",
    },
    endpoints: [
      { path: "/health", method: "GET", price: "0" },
      { path: "/swig-lping-wallet-chrome-brave-mv3.zip", method: "GET", price: "0" },
      { path: "/swig-lping-wallet-firefox-mv3.zip", method: "GET", price: "0" },
      { path: "/openapi.json", method: "GET", price: "0" },
    ],
  };
}

function buildAgentCard(origin: string) {
  return {
    name: "Savings Wallet",
    description:
      "Non-custodial Solana smart wallet backed by Swig (swigypWH…) featuring native TransactionV1 (0x81) signing, pre-sign simulation, recurring spend limits, and Chrome/Brave MV3 extension.",
    url: origin,
    version: "1.0.0",
    provider: {
      organization: "lping.fun",
      url: "https://lping.fun",
    },
    capabilities: {
      streaming: false,
      pushNotifications: false,
    },
    defaultInputModes: ["application/json", "text/plain"],
    defaultOutputModes: ["application/json", "text/plain"],
    skills: [
      {
        id: "swig_policy_management",
        name: "Swig On-Chain Policy Rules",
        description:
          "Inspect and construct Swig smart-account role rules (recurring spend caps, program allowlists, expiry slots, secp256r1 passkey authorities) on mainnet program swigypWHEksbC64pWKwah1WTeh9JXwx8H1rJHLdbQMB.",
        tags: ["solana", "swig", "smart-wallet", "policy"],
      },
      {
        id: "tx_v1_signing",
        name: "Native TransactionV1 (0x81) Signing & Simulation",
        description:
          "Parse, simulate balance deltas, and sign Solana TransactionV1 (0x81), TransactionV0 (0x80), and Legacy wires via Wallet Standard MV3 extension.",
        tags: ["solana", "transaction-v1", "wallet-standard", "simulation"],
      },
    ],
  };
}

function buildMcpCard(origin: string) {
  return {
    name: "lping-wallet",
    version: "1.0.0",
    description:
      "Client-side Swig smart wallet PWA + MV3 extension. For live swap/lock/quote MCP tools, connect to https://jup.lping.fun/mcp.",
    homepage: origin,
    extensionDownload: `${origin}/swig-lping-wallet-chrome-brave-mv3.zip`,
    firefoxExtensionDownload: `${origin}/swig-lping-wallet-firefox-mv3.zip`,
    relatedMcpServers: [
      { name: "lping-jup", url: "https://jup.lping.fun/mcp" },
      { name: "lping-vault", url: "https://vault.lping.fun/mcp" },
      { name: "lping-arena", url: "https://arena.lping.fun/mcp" },
    ],
    capabilities: {
      walletStandard: [
        "standard:connect",
        "standard:disconnect",
        "standard:events",
        "solana:signMessage",
        "solana:signTransaction",
        "solana:signAndSendTransaction",
        "solana:signAllTransactions",
        "solana:signTransactionV1",
        "solana:signAndSendTransactionV1",
      ],
    },
  };
}

function buildApiCatalog(origin: string) {
  return {
    linkset: [
      {
        anchor: origin,
        "service-desc": [{ href: `${origin}/openapi.json`, type: "application/openapi+json" }],
        describedby: [{ href: `${origin}/llms.txt`, type: "text/plain" }],
        payment: [{ href: `${origin}/.well-known/x402.json`, type: "application/json" }],
        "https://a2a-protocol.org/rel/agent-card": [
          { href: `${origin}/.well-known/agent-card.json`, type: "application/json" },
        ],
        "https://modelcontextprotocol.io/rel/server": [
          { href: `${origin}/.well-known/mcp.json`, type: "application/json" },
        ],
      },
    ],
  };
}

function buildOpenApi(origin: string) {
  return {
    openapi: "3.1.0",
    info: {
      title: "Savings Wallet",
      version: "1.0.0",
      description:
        "Edge shell and discovery API for wallet.lping.fun — non-custodial Swig smart wallet PWA and Chrome/Brave MV3 extension.",
    },
    servers: [{ url: origin }],
    paths: {
      "/health": {
        get: {
          summary: "Service health and verified on-chain constants",
          responses: {
            "200": {
              description: "Healthy",
              content: { "application/json": { schema: { type: "object" } } },
            },
          },
        },
      },
      "/swig-lping-wallet-mv3.zip": {
        get: {
          summary: "Download Chrome/Brave MV3 extension bundle",
          responses: {
            "200": {
              description: "ZIP archive of dist-ext/",
              content: { "application/zip": { schema: { type: "string", format: "binary" } } },
            },
          },
        },
      },
      "/llms.txt": {
        get: {
          summary: "LLM-readable summary",
          responses: { "200": { description: "Plain text overview" } },
        },
      },
      "/.well-known/x402.json": {
        get: {
          summary: "x402 v2 payment and pooled RPC manifest",
          responses: { "200": { description: "x402 manifest JSON" } },
        },
      },
      "/.well-known/agent-card.json": {
        get: {
          summary: "A2A Agent Card",
          responses: { "200": { description: "Agent card JSON" } },
        },
      },
      "/.well-known/mcp.json": {
        get: {
          summary: "MCP capability card",
          responses: { "200": { description: "MCP descriptor JSON" } },
        },
      },
      "/.well-known/api-catalog": {
        get: {
          summary: "RFC 9727 API catalog",
          responses: { "200": { description: "linkset+json catalog" } },
        },
      },
    },
  };
}

function renderPrivacyHtml(origin: string): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="theme-color" content="#0a0d12" />
  <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
  <title>Privacy Policy — Savings Wallet</title>
  <style>
    :root { color-scheme: dark; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 32px 16px 64px;
      background: #0a0d12 radial-gradient(720px 300px at 50% -100px, rgba(163,230,53,0.065), transparent 72%) no-repeat;
      color: #f3f4f6;
      font-family: Inter, ui-sans-serif, system-ui, -apple-system, sans-serif;
      font-size: 14px;
      line-height: 1.6;
    }
    main { max-width: 680px; margin: 0 auto; display: flex; flex-direction: column; gap: 16px; }
    .top { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
    .brand { display: inline-flex; align-items: center; gap: 8px; font-weight: 700; color: #f3f4f6; text-decoration: none; }
    .pill {
      display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px;
      border-radius: 9999px; font-size: 11px; font-weight: 600;
      background: rgba(163,230,53,0.11); color: #bef264; border: 1px solid rgba(163,230,53,0.34);
      text-decoration: none;
    }
    .card {
      background: #11161d; border: 1px solid rgba(255,255,255,0.07);
      border-radius: 16px; padding: 20px; display: flex; flex-direction: column; gap: 12px;
    }
    h1 { margin: 0; font-size: 22px; letter-spacing: -0.025em; }
    h2 { margin: 6px 0 0; font-size: 14px; color: #bef264; }
    p, li { margin: 0; color: #cbd5e1; }
    ul { margin: 0; padding-left: 18px; display: flex; flex-direction: column; gap: 6px; }
    code { font-family: "IBM Plex Mono", ui-monospace, monospace; font-size: 12px; color: #f3f4f6; background: #161c25; padding: 1px 5px; border-radius: 5px; }
    .meta { font-size: 12px; color: #6b7280; }
    a { color: #a3e635; }
  </style>
</head>
<body>
  <main>
    <div class="top">
      <a class="brand" href="/">Savings Wallet</a>
      <a class="pill" href="/">Back to Wallet</a>
    </div>
    <section class="card">
      <h1>Privacy Policy</h1>
      <div class="meta">Effective date: December 20, 2026 &middot; Applies to <code>${origin}</code> and the Savings Wallet Chrome / Brave / Firefox MV3 extension.</div>
      <h2>1. Zero Telemetry &amp; Zero Data Collection</h2>
      <p>Savings Wallet collects <strong>no analytics, no cookies, no trackers, no IP logs, no browsing history, and no personal data</strong>. The Firefox extension explicitly declares <code>data_collection_permissions.required: [&quot;none&quot;]</code>.</p>
      <h2>2. Local Encrypted Key Storage</h2>
      <p>Your Solana secret keys are generated or imported locally and encrypted strictly on your device using Web Crypto <code>AES-256-GCM</code> with <code>PBKDF2-SHA256</code> (600,000 iterations, random 16-byte salt and 12-byte IV). Plaintext secret keys and vault passwords are never transmitted to any server.</p>
      <h2>3. Network Requests Initiated by the Wallet</h2>
      <ul>
        <li><strong>Solana RPC:</strong> Public balance, token account, Swig/Squads account inspection, transaction simulation, and signed broadcast calls go solely to your configured RPC endpoint or public Solana RPC nodes (<code>solana-rpc.publicnode.com</code> / <code>api.mainnet.solana.com</code>).</li>
        <li><strong>Live prices &amp; savings counters:</strong> When enabled, USD price lookups call Jupiter Price API v3 (<code>lite-api.jup.ag</code>) and global/wallet lock counters read <code>https://wallet.lping.fun/api/counters</code> and <code>https://jup.lping.fun/api/state</code>.</li>
        <li><strong>Auto-Save / Swap &amp; Lock:</strong> Only when you explicitly preview a swap-lock transaction, the public wallet address and requested swap parameters are sent to <code>https://jup.lping.fun/api/build-tx</code> to return an unsigned transaction for local simulation and approval.</li>
      </ul>
      <h2>4. Permissions &amp; On-Chain Custody</h2>
      <p>Browser extension permissions exist solely to store your encrypted vault locally, open the approval popup when a dApp requests a signature, and communicate via the Wallet Standard bridge. All on-chain smart-account policies are enforced directly by the audited Swig mainnet program (<code>${SWIG_PROGRAM_ID}</code>).</p>
      <h2>5. Contact &amp; Verification</h2>
      <p>Source bundles and public manifests are available at <a href="/llms.txt">/llms.txt</a> and <a href="/openapi.json">/openapi.json</a>. On-chain records are public and permanently verifiable on Solana explorers.</p>
    </section>
  </main>
</body>
</html>`;
}

function withHeaders(res: Response, extra: Record<string, string>): Response {
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(extra)) {
    headers.set(k, v);
  }
  return new Response(res.body, {
    status: res.status,
    statusText: res.statusText,
    headers,
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const origin = (env.SITE_URL ?? SITE_URL).replace(/\/$/, "");
    const path = url.pathname;

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    if (path === "/health") {
      return jsonResponse(
        {
          ok: true,
          service: "lping-wallet",
          siteUrl: origin,
          custody: "swig",
          swigProgramId: SWIG_PROGRAM_ID,
          lpZapProgram: LP_ZAP_PROGRAM,
          whirlpoolProgram: WHIRLPOOL_PROGRAM,
          orcaAuthority: ORCA_AUTHORITY,
          toroSolMint: TOROSOL_MINT,
          holosolTreasury: HOLOSOL_TREASURY,
          supportedTxVersions: ["legacy", "v0 (0x80)", "v1 (0x81)"],
          extensionBundle: `${origin}/swig-lping-wallet-chrome-brave-mv3.zip`,
          firefoxExtensionBundle: `${origin}/swig-lping-wallet-firefox-mv3.zip`,
        },
        200,
        { link: discoveryLinkHeader(origin), "cache-control": "no-store" },
      );
    }

    if (path === "/llms.txt") {
      return textResponse(renderLlmsTxt(origin, false), "text/plain");
    }
    if (path === "/llms-full.txt") {
      return textResponse(renderLlmsTxt(origin, true), "text/plain");
    }
    if (path === "/.well-known/x402.json" || path === "/.well-known/x402") {
      return jsonResponse(buildX402(origin));
    }
    if (path === "/.well-known/agent-card.json" || path === "/.well-known/agent.json") {
      return jsonResponse(buildAgentCard(origin));
    }
    if (path === "/.well-known/mcp.json" || path === "/.well-known/mcp/server-card.json") {
      return jsonResponse(buildMcpCard(origin));
    }
    if (path === "/.well-known/api-catalog") {
      return jsonResponse(buildApiCatalog(origin), 200, {
        "content-type": "application/linkset+json; charset=utf-8",
      });
    }
    if (path === "/openapi.json") {
      return jsonResponse(buildOpenApi(origin), 200, {
        "content-type": "application/openapi+json; charset=utf-8",
      });
    }
    if (path === "/robots.txt") {
      return textResponse(`User-agent: *\nAllow: /\nSitemap: ${origin}/sitemap.xml\n`, "text/plain");
    }
    if (path === "/privacy" || path === "/privacy/") {
      return textResponse(renderPrivacyHtml(origin), "text/html");
    }
    if (path === "/sitemap.xml") {
      const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url><loc>${origin}/</loc></url>\n  <url><loc>${origin}/privacy</loc></url>\n  <url><loc>${origin}/llms.txt</loc></url>\n  <url><loc>${origin}/openapi.json</loc></url>\n</urlset>\n`;
      return textResponse(xml, "application/xml");
    }

    if (path === "/api/counters") {
      const walletParam = url.searchParams.get("wallet")?.trim() || null;
      if (walletParam && !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(walletParam)) {
        return jsonResponse({ ok: false, error: "Invalid wallet pubkey" }, 400);
      }
      try {
        const stateRes = await fetch("https://jup.lping.fun/api/state", {
          headers: { accept: "application/json" },
        });
        const state = stateRes.ok ? ((await stateRes.json()) as JupStateResp) : {};
        const prices: Record<string, number> = { ...(state.prices ?? {}) };
        if (!prices[WSOL_MINT] || !prices[USDC_MINT] || !prices[TOROSOL_MINT]) {
          try {
            const pRes = await fetch(
              `https://lite-api.jup.ag/price/v3?ids=${encodeURIComponent([WSOL_MINT, USDC_MINT, TOROSOL_MINT].join(","))}`,
              { headers: { accept: "application/json" } },
            );
            if (pRes.ok) {
              const pJson = (await pRes.json()) as Record<string, { usdPrice?: number }>;
              for (const [m, info] of Object.entries(pJson)) {
                if (typeof info?.usdPrice === "number" && info.usdPrice > 0) prices[m] = info.usdPrice;
              }
            }
          } catch {
            // keep existing prices
          }
        }
        const solPrice = prices[WSOL_MINT] ?? 0;
        const usdcPrice = prices[USDC_MINT] ?? 1;
        const yieldedUsd = await fetchRakeVaultFeesUsd(solPrice, usdcPrice);
        const recent = Array.isArray(state.hub?.recentLocks) ? state.hub!.recentLocks! : [];
        const uniqueSavers = state.hub?.uniqueSavers ?? 0;
        const globalMetrics = computeLockGroupMetrics(
          recent,
          state.hub?.totalLockedUsd ?? 0,
          state.hub?.totalLocks ?? 0,
          prices,
          yieldedUsd,
          0,
        );

        if (walletParam) {
          const walletRows = recent.filter((r) => r.wallet === walletParam);
          const lb = state.hub?.leaderboard?.find((x) => x.wallet === walletParam);
          const walletMetrics = computeLockGroupMetrics(
            walletRows,
            lb?.usdLocked ?? 0,
            lb?.lockCount ?? 0,
            prices,
            0, // User-specific Orca position fee scanning requires custom RPC
            0,
          );
          return jsonResponse(
            {
              ok: true,
              asOf: Date.now(),
              scope: "wallet",
              wallet: walletParam,
              uniqueSavers,
              ...walletMetrics,
              global: { uniqueSavers, ...globalMetrics },
              note: "Cost basis = USD dollarized at lock time. Global yield reads live rake_vault Orca Position PDAs.",
            },
            200,
            { "cache-control": "public, max-age=10" },
          );
        }

        return jsonResponse(
          {
            ok: true,
            asOf: Date.now(),
            scope: "global",
            uniqueSavers,
            ...globalMetrics,
            note: "Cost basis = USD dollarized at lock time. Yield reads live rake_vault Orca Position PDAs; Paid=0 until Tag 4 claims.",
          },
          200,
          { "cache-control": "public, max-age=10" },
        );
      } catch (err) {
        return jsonResponse(
          { ok: false, error: err instanceof Error ? err.message : "Failed to compute live counters" },
          502,
        );
      }
    }

    if (path === "/api/app-scopes") {
      return jsonResponse({
        ok: true,
        walletOrigin: origin,
        swigProgramId: SWIG_PROGRAM_ID,
        updatedAt: "2026-12-20",
        scopes: [
          {
            appId: "lping-jup",
            label: "jup.lping.fun",
            origin: "https://jup.lping.fun",
            programs: [LP_ZAP_PROGRAM, WHIRLPOOL_PROGRAM, "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4"],
            dailySolCapLamports: 250_000_000,
            sessionHours: 24,
            verified: true,
          },
          {
            appId: "lping-vault",
            label: "vault.lping.fun",
            origin: "https://vault.lping.fun",
            programs: [LP_ZAP_PROGRAM, WHIRLPOOL_PROGRAM, "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4"],
            dailySolCapLamports: 250_000_000,
            sessionHours: 24,
            verified: true,
          },
          {
            appId: "lping-arena",
            label: "arena.lping.fun",
            origin: "https://arena.lping.fun",
            programs: [LP_ZAP_PROGRAM, WHIRLPOOL_PROGRAM, "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4"],
            dailySolCapLamports: 250_000_000,
            sessionHours: 24,
            verified: true,
          },
          {
            appId: "lping-gobbler",
            label: "lping.fun",
            origin: "https://lping.fun",
            programs: [LP_ZAP_PROGRAM, WHIRLPOOL_PROGRAM],
            dailySolCapLamports: 250_000_000,
            sessionHours: 24,
            verified: true,
          },
          {
            appId: "torosol",
            label: "torosol.fun",
            origin: "https://torosol.fun",
            programs: [
              "62sN5ruWpmEssLxmfwgvEPpsE9oAcUAhJgtWeDdNahHP",
              "Fwd8W2RJ3ptGutucK1aTUYfe8iXj37WtjQBzUx7awF9K",
              "SP12tWFxD9oJsVWNavTTBZvMbA6gkAmxtVgxdqvyvhY",
              LP_ZAP_PROGRAM,
            ],
            dailySolCapLamports: 500_000_000,
            sessionHours: 24,
            verified: true,
            note: "Verified mainnet LST programs (62sN5ruW, Fwd8W2RJ, SP12tWFx, ETZVHjJs).",
          },
          {
            appId: "starswar",
            label: "starswar.holosol.xyz",
            origin: "https://starswar.holosol.xyz",
            programs: ["Hbu4EByGc17GxHYyiazxDMvtL6VvKxV4aRsZW95uzfu7"],
            dailySolCapLamports: 250_000_000,
            sessionHours: 24,
            verified: true,
            note: "Verified executable mainnet program Hbu4EByG + toroSOL T22 integration.",
          },
          {
            appId: "combos",
            label: "combos.holosol.xyz",
            origin: "https://combos.holosol.xyz",
            programs: [
              LP_ZAP_PROGRAM,
              "62sN5ruWpmEssLxmfwgvEPpsE9oAcUAhJgtWeDdNahHP",
              "9ThRixp46TwtAhjxn2apyojMogQr3vvXUCBCsNrhFSgC",
              "Fwd8W2RJ3ptGutucK1aTUYfe8iXj37WtjQBzUx7awF9K",
              WHIRLPOOL_PROGRAM,
              "SP12tWFxD9oJsVWNavTTBZvMbA6gkAmxtVgxdqvyvhY",
            ],
            dailySolCapLamports: 250_000_000,
            sessionHours: 24,
            verified: true,
            note: "Multi-leg verified Solana combos scoped strictly to live mainnet programs.",
          },
          {
            appId: "pulse",
            label: "pulse.holosol.xyz",
            origin: "https://pulse.holosol.xyz",
            programs: [
              "62sN5ruWpmEssLxmfwgvEPpsE9oAcUAhJgtWeDdNahHP",
              "4GMGc9aorW8GAWhAY3GrskuEX5PWnxwka9XGvYvz8Fvj",
              "HKiSnPXaozmjKS3LavS4ic6w5JghC15gQKX7RYAwC24V",
              "Fwd8W2RJ3ptGutucK1aTUYfe8iXj37WtjQBzUx7awF9K",
            ],
            dailySolCapLamports: 100_000_000,
            sessionHours: 24,
            verified: true,
            note: "Verified Pulse mainnet programs (62sN5ruW, 4GMGc9ao, HKiSnPXa, Fwd8W2RJ).",
          },
          {
            appId: "kash-dash",
            label: "kash-dash.jarettrsdunn.workers.dev",
            origin: "https://kash-dash.jarettrsdunn.workers.dev",
            programs: ["7LHp1cBFPnEMvyLHbbQ9qsXtDby8JdTv1QFrYkcNDPeN"],
            dailySolCapLamports: 100_000_000,
            sessionHours: 24,
            verified: true,
            note: "Verified executable mainnet program 7LHp1cBF.",
          },
          {
            appId: "live-nash",
            label: "live.nash.trading",
            origin: "https://live.nash.trading",
            programs: [
              "34xEGh8xQdeovFrvP4owSYFsSFWRXyPbfeRe23qHWsbT",
              "8gyrzcYivmXj4itFgTTbXbdnusVUQRQ6AyqhQvqo8XXQ",
              "9ThRixp46TwtAhjxn2apyojMogQr3vvXUCBCsNrhFSgC",
              "62sN5ruWpmEssLxmfwgvEPpsE9oAcUAhJgtWeDdNahHP",
              "4GMGc9aorW8GAWhAY3GrskuEX5PWnxwka9XGvYvz8Fvj",
            ],
            dailySolCapLamports: 250_000_000,
            sessionHours: 24,
            verified: true,
            note: "Verified live.nash.trading mainnet programs (34xEGh8x, 8gyrzcYi, 9ThRixp4, 62sN5ruW, 4GMGc9ao).",
          },
          {
            appId: "holosol",
            label: "holosol.xyz",
            origin: "https://holosol.xyz",
            programs: ["HKiSnPXaozmjKS3LavS4ic6w5JghC15gQKX7RYAwC24V"],
            treasury: HOLOSOL_TREASURY,
            dailySolCapLamports: 50_000_000,
            sessionHours: 168,
            verified: true,
            note: "Destination-scoped x402 RPC credit top-ups strictly to Holosol Treasury (EimgziyP…).",
          },
          {
            appId: "stacc-trade",
            label: "stacc.trade",
            origin: "https://stacc.trade",
            programs: [],
            dailySolCapLamports: 50_000_000,
            sessionHours: 24,
            verified: false,
            note: "read/x402 preset — add venue program IDs before trading",
          },
          {
            appId: "nash-trading",
            label: "nash.trading",
            origin: "https://nash.trading",
            programs: [],
            dailySolCapLamports: 50_000_000,
            sessionHours: 24,
            verified: false,
            note: "read/x402 preset — add venue program IDs before trading",
          },
          {
            appId: "surebets",
            label: "surebets.fun",
            origin: "https://surebets.fun",
            programs: [],
            dailySolCapLamports: 50_000_000,
            sessionHours: 24,
            verified: false,
            note: "read/x402 preset — add venue program IDs before trading",
          },
          {
            appId: "noflowers",
            label: "noflowers.fyi",
            origin: "https://noflowers.fyi",
            programs: [],
            dailySolCapLamports: 50_000_000,
            sessionHours: 24,
            verified: false,
            note: "read/x402 preset — add venue program IDs before trading",
          },
          {
            appId: "gameception",
            label: "gameception.games",
            origin: "https://gameception.games",
            programs: [],
            dailySolCapLamports: 50_000_000,
            sessionHours: 24,
            verified: false,
            note: "read/x402 preset — add venue program IDs before trading",
          },
          {
            appId: "wakinggames",
            label: "wakinggames.games",
            origin: "https://wakinggames.games",
            programs: [],
            dailySolCapLamports: 50_000_000,
            sessionHours: 24,
            verified: false,
            note: "read/x402 preset — add venue program IDs before trading",
          },
        ],
      });
    }

    if (path === "/swig-pwa-kit.js") {
      const asset = await env.ASSETS.fetch(request);
      if (asset.ok) {
        return withHeaders(asset, {
          ...CORS_HEADERS,
          "content-type": "application/javascript; charset=utf-8",
          "cache-control": "public, max-age=300",
        });
      }
      return new Response("Not Found", { status: 404, headers: BASE_HEADERS });
    }

    if (path === "/favicon.svg") {
      const asset = await env.ASSETS.fetch(request);
      if (asset.ok) {
        return withHeaders(asset, {
          ...BASE_HEADERS,
          "content-type": "image/svg+xml; charset=utf-8",
          "cache-control": "public, max-age=86400",
        });
      }
      return new Response("Not Found", { status: 404, headers: BASE_HEADERS });
    }

    if (path === "/manifest.webmanifest") {
      const asset = await env.ASSETS.fetch(request);
      if (asset.ok) {
        return withHeaders(asset, {
          ...BASE_HEADERS,
          "content-type": "application/manifest+json; charset=utf-8",
          "cache-control": "public, max-age=3600",
        });
      }
      return new Response("Not Found", { status: 404, headers: BASE_HEADERS });
    }

    if (path === "/api/xnfts") {
      const regReq = new Request(new URL("/xnfts/registry.json", request.url), {
        method: "GET",
        headers: request.headers,
      });
      const asset = await env.ASSETS.fetch(regReq);
      if (asset.ok) {
        return withHeaders(asset, {
          ...CORS_HEADERS,
          "content-type": "application/json; charset=utf-8",
          "cache-control": "public, max-age=120",
        });
      }
      return jsonResponse({ ok: false, error: "xNFT registry not published" }, 404);
    }

    if (path === "/api/xnfts/onchain") {
      const regReq = new Request(new URL("/xnfts/onchain-xnfts.json", request.url), {
        method: "GET",
        headers: request.headers,
      });
      const asset = await env.ASSETS.fetch(regReq);
      if (asset.ok) {
        return withHeaders(asset, {
          ...CORS_HEADERS,
          "content-type": "application/json; charset=utf-8",
          "cache-control": "public, max-age=300",
        });
      }
      return jsonResponse({ ok: false, error: "on-chain xNFT index not published" }, 404);
    }

    if (path === "/api/icon") {
      const rawOrigin = (url.searchParams.get("origin") ?? "").trim();
      let parsed: URL;
      try {
        parsed = new URL(rawOrigin);
      } catch {
        return jsonResponse({ ok: false, error: "Invalid origin" }, 400);
      }
      const h = parsed.hostname.toLowerCase();
      if (
        parsed.protocol !== "https:" ||
        !h.includes(".") ||
        h === "localhost" ||
        h.endsWith(".local") ||
        /^(\d+\.){3}\d+$/.test(h) ||
        h.includes(":")
      ) {
        return jsonResponse({ ok: false, error: "Blocked origin" }, 400);
      }
      const cacheKey = new Request(`${origin}/api/icon?origin=${encodeURIComponent(parsed.origin)}`, { method: "GET" });
      const edgeCache = (caches as unknown as { default?: Cache }).default;
      if (edgeCache) {
        const hit = await edgeCache.match(cacheKey);
        if (hit) return hit;
      }
      const candidates = [`${parsed.origin}/favicon.svg`, `${parsed.origin}/favicon.ico`, `${parsed.origin}/apple-touch-icon.png`];
      for (const target of candidates) {
        try {
          const r = await fetch(target, {
            signal: AbortSignal.timeout(3_000),
            headers: { "user-agent": "SavingsWalletIconProxy/1.0" },
          });
          const ct = (r.headers.get("content-type") ?? "").toLowerCase();
          if (r.ok && (ct.startsWith("image/") || ct.includes("icon") || target.endsWith(".svg"))) {
            const buf = await r.arrayBuffer();
            if (buf.byteLength > 0 && buf.byteLength <= 200_000) {
              const resp = new Response(buf, {
                status: 200,
                headers: {
                  ...CORS_HEADERS,
                  "content-type": ct.startsWith("image/") ? ct : target.endsWith(".svg") ? "image/svg+xml" : "image/x-icon",
                  "cache-control": "public, max-age=86400",
                },
              });
              if (edgeCache) await edgeCache.put(cacheKey, resp.clone());
              return resp;
            }
          }
        } catch {
          // try next candidate
        }
      }
      const miss = new Response(null, {
        status: 404,
        headers: { ...CORS_HEADERS, "cache-control": "public, max-age=3600" },
      });
      if (edgeCache) await edgeCache.put(cacheKey, miss.clone());
      return miss;
    }

    if (path === "/api/token-meta") {
      const raw = (url.searchParams.get("mints") ?? "").trim();
      const mints = Array.from(
        new Set(raw.split(",").map((s) => s.trim()).filter((s) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s))),
      ).slice(0, 50);
      if (mints.length === 0) {
        return jsonResponse({ ok: false, error: "Provide ?mints=MINT1,MINT2 (valid base58)" }, 400);
      }
      const cacheKey = new Request(`${origin}/api/token-meta?mints=${mints.sort().join(",")}`, { method: "GET" });
      const edgeCache = (caches as unknown as { default?: Cache }).default;
      if (edgeCache) {
        const hit = await edgeCache.match(cacheKey);
        if (hit) return hit;
      }
      const meta: Record<string, { symbol: string; name: string; logoUrl: string | null; uri?: string | null }> = {};
      try {
        const jRes = await fetch(`https://lite-api.jup.ag/tokens/v2/search?query=${encodeURIComponent(mints.join(","))}`, {
          headers: { accept: "application/json" },
          signal: AbortSignal.timeout(7_000),
        });
        if (jRes.ok) {
          const rows = (await jRes.json()) as Array<{ id?: string; symbol?: string; name?: string; icon?: string }>;
          for (const row of Array.isArray(rows) ? rows : []) {
            if (!row?.id || !mints.includes(row.id)) continue;
            const icon = typeof row.icon === "string" && /^https:\/\//i.test(row.icon) ? row.icon : null;
            meta[row.id] = {
              symbol: String(row.symbol || "").slice(0, 24),
              name: String(row.name || "").slice(0, 64),
              logoUrl: icon,
            };
          }
        }
      } catch {
        // fallback to on-chain T22 metadata below
      }
      const missing = mints.filter((m) => !meta[m]);
      if (missing.length > 0) {
        try {
          const rpcRes = await fetch("https://api.mainnet.solana.com", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              method: "getMultipleAccounts",
              params: [missing.slice(0, 25), { encoding: "jsonParsed", commitment: "confirmed" }],
            }),
            signal: AbortSignal.timeout(6_000),
          });
          if (rpcRes.ok) {
            const j = (await rpcRes.json()) as {
              result?: { value?: Array<{ data?: { parsed?: { info?: { extensions?: Array<{ extension?: string; state?: { name?: string; symbol?: string; uri?: string } }> } } } } | null> };
            };
            const vals = j.result?.value ?? [];
            vals.forEach((v, idx) => {
              const exts = v?.data?.parsed?.info?.extensions ?? [];
              const tm = exts.find((e) => e.extension === "tokenMetadata")?.state;
              if (tm && (tm.symbol || tm.name)) {
                meta[missing[idx]] = {
                  symbol: String(tm.symbol || "").slice(0, 24),
                  name: String(tm.name || "").slice(0, 64),
                  logoUrl: null,
                  uri: typeof tm.uri === "string" && /^https:\/\//i.test(tm.uri) ? tm.uri : null,
                };
              }
            });
          }
        } catch {
          // leave unresolved
        }
      }
      const ttl = Object.keys(meta).length > 0 ? 86_400 : 600;
      const resp = new Response(JSON.stringify({ ok: true, count: Object.keys(meta).length, meta }), {
        status: 200,
        headers: {
          ...CORS_HEADERS,
          "content-type": "application/json; charset=utf-8",
          "cache-control": `public, max-age=${ttl}`,
        },
      });
      if (edgeCache) {
        await edgeCache.put(cacheKey, resp.clone()).catch(() => {});
      }
      return resp;
    }

    if (path === "/og/wallet.svg" || path === "/og.svg") {
      const esc = (s: string) =>
        String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
      let locked = "$—";
      let earned = "$—";
      let upnl = "$—";
      let locks = "live";
      try {
        const cr = await fetch("https://jup.lping.fun/api/counters", {
          headers: { accept: "application/json" },
        });
        if (cr.ok) {
          const cj = (await cr.json()) as {
            lockCount?: number;
            savedCostUsd?: number;
            yieldedUsd?: number;
            paidUsd?: number;
            upnlUsd?: number;
            upnlPct?: number;
          };
          const fmtU = (v: number) => {
            const a = Math.abs(v);
            if (!Number.isFinite(v)) return "$0.00";
            if (a === 0) return "$0.00";
            if (a < 0.01) return `${v < 0 ? "-" : ""}$${a.toFixed(4)}`;
            return `${v < 0 ? "-" : ""}$${a.toFixed(2)}`;
          };
          locked = fmtU(cj.savedCostUsd ?? 0);
          earned = `+${fmtU((cj.yieldedUsd ?? 0) + (cj.paidUsd ?? 0))}`;
          upnl = `${(cj.upnlUsd ?? 0) >= 0 ? "+" : ""}${fmtU(cj.upnlUsd ?? 0)} (${(cj.upnlPct ?? 0) >= 0 ? "+" : ""}${(cj.upnlPct ?? 0).toFixed(1)}%)`;
          locks = `${cj.lockCount ?? 0} locks`;
        }
      } catch {
        // render honest dash placeholders if upstream unavailable
      }
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <defs>
    <radialGradient id="g" cx="72%" cy="46%" r="52%">
      <stop offset="0%" stop-color="#a3e635" stop-opacity="0.16"/>
      <stop offset="100%" stop-color="#0a0d12" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="1200" height="630" fill="#0a0d12"/>
  <rect width="1200" height="630" fill="url(#g)"/>
  <g stroke="#1b2230" stroke-width="1" opacity="0.5">
    <line x1="0" y1="158" x2="1200" y2="158"/><line x1="0" y1="315" x2="1200" y2="315"/><line x1="0" y1="472" x2="1200" y2="472"/>
    <line x1="300" y1="0" x2="300" y2="630"/><line x1="600" y1="0" x2="600" y2="630"/><line x1="900" y1="0" x2="900" y2="630"/>
  </g>
  <rect x="76" y="138" width="52" height="52" rx="14" fill="#a3e635" fill-opacity="0.12" stroke="#a3e635" stroke-opacity="0.45"/>
  <text x="148" y="176" fill="#f3f5f7" font-family="Inter,system-ui,sans-serif" font-size="30" font-weight="700">Savings Wallet</text>
  <text x="76" y="290" fill="#f3f5f7" font-family="Inter,system-ui,sans-serif" font-size="76" font-weight="800" letter-spacing="-2">SAVINGS</text>
  <text x="76" y="366" fill="#a3e635" font-family="Inter,system-ui,sans-serif" font-size="76" font-weight="800" letter-spacing="-2">WALLET.</text>
  <rect x="76" y="408" width="545" height="42" rx="21" fill="#131923" stroke="#263042"/>
  <text x="98" y="435" fill="#9ca8bb" font-family="IBM Plex Mono,monospace" font-size="18" font-weight="500">0x81 · xNFTs · AllDomains/SNS/Tor · 0.45%</text>
  <rect x="690" y="140" width="434" height="330" rx="22" fill="#11161f" stroke="#232c3d"/>
  <text x="726" y="190" fill="#8b97ab" font-family="IBM Plex Mono,monospace" font-size="16">LIVE · ${esc(locks)}</text>
  <text x="726" y="240" fill="#9ca8bb" font-family="Inter,sans-serif" font-size="17">Locked Forever (Sunk)</text>
  <text x="726" y="280" fill="#f3f5f7" font-family="IBM Plex Mono,monospace" font-size="34" font-weight="700">${esc(locked)}</text>
  <line x1="726" y1="306" x2="1088" y2="306" stroke="#232c3d"/>
  <text x="726" y="340" fill="#9ca8bb" font-family="Inter,sans-serif" font-size="17">Earned (Realized)</text>
  <text x="726" y="376" fill="#a3e635" font-family="IBM Plex Mono,monospace" font-size="28" font-weight="700">${esc(earned)}</text>
  <text x="726" y="418" fill="#9ca8bb" font-family="Inter,sans-serif" font-size="17">uPnL (Unrealized)</text>
  <text x="726" y="448" fill="#d9f99d" font-family="IBM Plex Mono,monospace" font-size="24" font-weight="600">${esc(upnl)}</text>
  <text x="76" y="566" fill="#6f7c91" font-family="IBM Plex Mono,monospace" font-size="18">wallet.lping.fun · lping.fun · toroSOL · holosol.xyz</text>
</svg>`;
      return new Response(svg, {
        status: 200,
        headers: {
          ...CORS_HEADERS,
          "content-type": "image/svg+xml; charset=utf-8",
          "cache-control": "public, max-age=60",
        },
      });
    }

    if (path === "/api/ouija-directory") {
      const regReq = new Request(new URL("/ouija/directory.json", request.url), {
        method: "GET",
        headers: request.headers,
      });
      const asset = await env.ASSETS.fetch(regReq);
      if (asset.ok) {
        return withHeaders(asset, {
          ...CORS_HEADERS,
          "content-type": "application/json; charset=utf-8",
          "cache-control": "public, max-age=300",
        });
      }
      return jsonResponse({ ok: false, error: "Ouija directory not published" }, 404);
    }

    if (
      path === "/xnfts/registry.json" ||
      path === "/xnfts/xnft.schema.json" ||
      path === "/xnfts/CONTRIBUTING.md" ||
      path === "/xnfts/templates/example-xnft.json" ||
      (path.startsWith("/xnfts/manifests/") && path.endsWith(".xnft.json") && !path.includes(".."))
    ) {
      const asset = await env.ASSETS.fetch(request);
      if (asset.ok) {
        const ct = path.endsWith(".md")
          ? "text/markdown; charset=utf-8"
          : "application/json; charset=utf-8";
        return withHeaders(asset, {
          ...CORS_HEADERS,
          "content-type": ct,
          "cache-control": "public, max-age=120",
        });
      }
      return jsonResponse({ ok: false, error: `Not found: ${path}` }, 404);
    }

    if (path === "/extension-stores.json") {
      const asset = await env.ASSETS.fetch(request);
      if (asset.ok) {
        return withHeaders(asset, {
          ...CORS_HEADERS,
          "content-type": "application/json; charset=utf-8",
          "cache-control": "public, max-age=60",
        });
      }
      return jsonResponse({ ok: false, error: "extension-stores.json not found" }, 404);
    }

    const zipFilename =
      path === "/swig-lping-wallet-firefox-mv3.zip"
        ? "swig-lping-wallet-firefox-mv3.zip"
        : path === "/swig-lping-wallet-source.zip"
          ? "swig-lping-wallet-source.zip"
          : path === "/swig-lping-wallet-chrome-brave-mv3.zip" || path === "/swig-lping-wallet-mv3.zip"
            ? "swig-lping-wallet-chrome-brave-mv3.zip"
            : null;

    if (zipFilename) {
      const targetReq = new Request(new URL(`/${zipFilename}`, request.url), {
        method: request.method,
        headers: request.headers,
      });
      const asset = await env.ASSETS.fetch(targetReq);
      if (asset.ok) {
        return withHeaders(asset, {
          ...CORS_HEADERS,
          "content-type": "application/zip",
          "content-disposition": `attachment; filename="${zipFilename}"`,
          "cache-control": "public, max-age=300",
        });
      }
      return jsonResponse({ ok: false, error: `Extension bundle ${zipFilename} not yet published` }, 404);
    }

    const assetRes = await env.ASSETS.fetch(request);
    if (assetRes.ok) {
      const extra: Record<string, string> = { ...BASE_HEADERS };
      if (path === "/" || path === "/index.html") {
        extra.link = discoveryLinkHeader(origin);
        extra["cache-control"] = "no-cache";
      }
      return withHeaders(assetRes, extra);
    }

    // Return honest 404 JSON for unknown /api/* routes instead of SPA HTML fallback
    if (path.startsWith("/api/")) {
      return jsonResponse({ ok: false, error: `Unknown API route: ${path}` }, 404);
    }

    // SPA fallback for client routes
    if (!path.includes(".") && (request.method === "GET" || request.method === "HEAD")) {
      const indexReq = new Request(new URL("/index.html", request.url), {
        method: request.method,
        headers: request.headers,
      });
      const fallback = await env.ASSETS.fetch(indexReq);
      if (fallback.ok) {
        return withHeaders(fallback, {
          ...BASE_HEADERS,
          link: discoveryLinkHeader(origin),
          "cache-control": "no-cache",
        });
      }
    }

    return new Response("Not Found", { status: 404, headers: BASE_HEADERS });
  },
};
