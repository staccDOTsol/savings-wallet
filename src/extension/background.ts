// Cross-browser MV3 background worker (Chrome / Brave service_worker + Firefox background.scripts).
// Uses `extApi` shim (`browser ?? chrome`), keeps decrypted vault ONLY in memory with auto-lock timer,
// queues approvals (`popup.html?approval=<id>`), validates origin + replay + app-scopes.ts!

import "../core/buffer-polyfill.ts";
import { CA_LINKS_STORAGE_KEY, hasCaLinksPermission, loadCaLinksEnabled, type DataPermissions } from "./ca-linkifier.ts";
import { checkSigner, checkTransactionAccount, connectedAddress, RECONNECT } from "../core/account-binding.ts";
import {
  withinBridgeTimeout,
  EXT_BRIDGE_CHANNEL,
  EXT_STORAGE_CONNECTED_ORIGINS_KEY,
  type ApprovalKind,
  type BridgeRequest,
  type BridgeResponse,
  type PendingApproval,
  type PopupBackgroundState,
  type PopupMessage,
  type TokenIntelItem,
  type TokenIntelResponse,
} from "../core/protocol.ts";
import { EncryptedVault, createChromeStorage } from "../core/vault.ts";
import {
  DEFAULT_AUTO_APPROVE_MAX_LAMPORTS,
  evaluateAutoApprove,
  loadWalletConfig,
  saveWalletConfig,
} from "../core/config.ts";
import { decodeBase64, encodeBase64 } from "../core/codec.ts";
import {
  decodeTxSummary,
  sendAndConfirmWire,
  signMessageWithKeypair,
  signWireTransaction,
  simulateTx,
} from "../core/tx-engine.ts";
import { validateAppSessionRequest } from "../core/app-scopes.ts";
import { buildSwigSignTx } from "../core/swig.ts";
import { checkAdditionalPayer, estimatedSwigFee, verifySwigFeePayer } from "../core/swig-fee-payer.ts";
import { parseIntent, fetchReplacement, validateAncillary, JUP6, RFQ, ATTEST, JUP_ORIGINS, type RequotePreview } from "../core/jupiter-requote.ts";
import { replaceFeeOnlySponsor } from "../core/swig-external-payer.ts";
import { Connection, PublicKey, TransactionInstruction, VersionedTransaction, type Keypair } from "@solana/web3.js";
import { LP_ZAP_PROGRAM_ID, SOL_MINT, SWIG_PROGRAM_ID } from "../core/codec.ts";
import { compileUnsignedTransactionV1, parseTransactionV1, V1_MAX_TX_BYTES, V1_VERSION_PREFIX, type V1Config } from "../core/txv1.ts";
import { buildSwigAutoSaveAppendIxs, inferGrossWsolFromInnerIxs } from "../core/swig-autosave.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const extApi: typeof chrome = (globalThis as any).browser ?? (globalThis as any).chrome;

const vaultStorage = createChromeStorage();
const vault = new EncryptedVault({ storage: vaultStorage });

interface PendingEntry {
  approval: PendingApproval;
  resolve: (value: BridgeResponse) => void;
  windowId?: number;
  inFlight?: boolean;
  replacement?: { preview: RequotePreview; wrapped: SwigWrapResult; authority: string; payer: string; rpcUrl: string };
}

class RetryableApprovalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RetryableApprovalError";
  }
}

class JupiterReplacementRequired extends RetryableApprovalError {
  constructor(public instructions: TransactionInstruction[], public external: string[]) { super("Jupiter requires distinct counterparty authorization. A new AMM quote must be reviewed."); }
}
const SESSION_UNLOCK_KEY = "swig_session_unlock_v1";
const SIGNER_MODE_KEY = "swig_lping_signer_mode_v1";
const CANONICAL_SYMBOL_MINTS: Record<string, string> = {
  SOL: "So11111111111111111111111111111111111111112",
  WSOL: "So11111111111111111111111111111111111111112",
  USDC: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  USDT: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
  TOROSOL: "Gmd2K22WVRjhMH7eFfAWNa2y782zKSgHcgd8Gd457Mzt",
  WIRE: "CafNJDCEJ1cBZzAt6gboYezTmW6RLE4bJr6NrVWopump",
};
const tokenIntelCache = new Map<string, { ts: number; data: TokenIntelResponse }>();
const mintCheckCache = new Map<string, { ts: number; isMint: boolean }>();
const recentDirectBroadcasts = new Map<string, { ts: number; sig: string }>();

async function handleCheckMints(addresses: string[]): Promise<{ ok: boolean; mints: Record<string, boolean> }> {
  const unique = Array.from(
    new Set(
      (Array.isArray(addresses) ? addresses : [])
        .map((a) => (typeof a === "string" ? a.trim() : ""))
        .filter((a) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(a)),
    ),
  ).slice(0, 100);
  const out: Record<string, boolean> = {};
  const toQuery: string[] = [];
  const now = Date.now();
  for (const a of unique) {
    const hit = mintCheckCache.get(a);
    if (hit && now - hit.ts < 600_000) {
      out[a] = hit.isMint;
    } else {
      toQuery.push(a);
    }
  }
  if (toQuery.length > 0) {
    const cfg = await loadWalletConfig(vaultStorage);
    const urls = Array.from(new Set([cfg.rpcUrl, "https://solana-rpc.publicnode.com"]));
    let values: Array<{ owner?: string; data?: { parsed?: { type?: string } } } | null> | null = null;
    for (const rpcUrl of urls) {
      try {
        const res = (await fetchCaData(rpcUrl, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "getMultipleAccounts",
            params: [toQuery, { encoding: "jsonParsed" }],
          }),
          signal: AbortSignal.timeout(5_000),
        }).then((r) => r.json())) as {
          result?: { value?: Array<{ owner?: string; data?: { parsed?: { type?: string } } } | null> };
        };
        if (Array.isArray(res?.result?.value)) {
          values = res.result.value;
          break;
        }
      } catch {
        // try fallback
      }
    }
    if (values) {
      for (let i = 0; i < toQuery.length; i++) {
        const v = values[i];
        const isTokProg =
          v?.owner === "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" ||
          v?.owner === "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
        const isMint = Boolean(isTokProg && v?.data?.parsed?.type === "mint");
        mintCheckCache.set(toQuery[i], { ts: now, isMint });
        out[toQuery[i]] = isMint;
      }
    }
  }
  return { ok: true, mints: out };
}

// Revocation in about:addons also switches off existing content scripts.
let lookupSession = new AbortController();
function cancelCaLookups() {
  lookupSession.abort();
  lookupSession = new AbortController();
  tokenIntelCache.clear();
  mintCheckCache.clear();
}
extApi.permissions?.onRemoved?.addListener((removed: DataPermissions) => {
  if (removed.data_collection?.includes("websiteContent")) {
    cancelCaLookups();
    void extApi.storage.local.set({ [CA_LINKS_STORAGE_KEY]: false }).catch(() => {});
  }
});

// Re-check on follow-up requests, including RPC fallbacks after a timeout.
async function fetchCaData(url: string, options: RequestInit): Promise<Response> {
  const { signal } = lookupSession;
  if (!await loadCaLinksEnabled()) throw new Error("Page lookups are off");
  return fetch(url, {
    ...options,
    signal: options.signal ? AbortSignal.any([signal, options.signal]) : signal,
  });
}

interface DexPair {
  chainId?: string;
  dexId?: string;
  pairAddress?: string;
  baseToken?: { address?: string; symbol?: string; name?: string };
  priceUsd?: string;
  priceChange?: { m5?: number; h1?: number; h6?: number; h24?: number };
  liquidity?: { usd?: number };
  volume?: { h24?: number };
  txns?: { h24?: { buys?: number; sells?: number } };
  pairCreatedAt?: number;
  url?: string;
  marketCap?: number;
  fdv?: number;
  info?: { imageUrl?: string };
}

function safeHttps(u: unknown): string | null {
  if (typeof u !== "string" || !u) return null;
  try {
    return new URL(u).protocol === "https:" ? u : null;
  } catch {
    return null;
  }
}

function synthDeltaPoints(p: number | null, ch?: DexPair["priceChange"]): number[] {
  if (!p || !Number.isFinite(p) || p <= 0 || !ch) return [];
  const back = (pct: number | undefined) =>
    pct !== undefined && Number.isFinite(pct) && pct > -99 ? p / (1 + pct / 100) : null;
  const pts = [back(ch.h24), back(ch.h6), back(ch.h1), back(ch.m5), p].filter(
    (x): x is number => x !== null && Number.isFinite(x) && x > 0,
  );
  return pts.length >= 2 ? pts : [];
}

async function fetchGeckoOhlcv(pairAddress: string | null): Promise<number[]> {
  if (!pairAddress || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(pairAddress)) return [];
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 1100);
  try {
    const res = await fetchCaData(
      `https://api.geckoterminal.com/api/v2/networks/solana/pools/${pairAddress}/ohlcv/hour?limit=24`,
      { signal: ctrl.signal, headers: { accept: "application/json" } },
    );
    if (!res.ok) return [];
    const j = (await res.json()) as { data?: { attributes?: { ohlcv_list?: number[][] } } };
    const list = j?.data?.attributes?.ohlcv_list;
    if (!Array.isArray(list) || list.length < 2) return [];
    return [...list]
      .reverse()
      .map((row) => Number(row?.[4]))
      .filter((x) => Number.isFinite(x) && x > 0);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

async function fetchTokenIntel(mint?: string, symbol?: string): Promise<TokenIntelResponse> {
  const cleanMint = mint?.trim() ?? "";
  const cleanSym = symbol?.trim().toUpperCase().replace(/^\$/, "") ?? "";
  const isMint = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(cleanMint);
  const isSym = /^[A-Z0-9_]{1,16}$/.test(cleanSym);
  if (!isMint && !isSym) {
    return { ok: false, query: cleanMint || cleanSym, kind: isMint ? "mint" : "symbol", items: [], error: "Invalid token query" };
  }
  const cacheKey = isMint ? `m:${cleanMint}` : `s:${cleanSym}`;
  const cached = tokenIntelCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < 30_000) return cached.data;

  try {
    const urls: string[] = [];
    if (isMint) {
      urls.push(`https://api.dexscreener.com/latest/dex/tokens/${encodeURIComponent(cleanMint)}`);
    } else {
      const canonical = CANONICAL_SYMBOL_MINTS[cleanSym];
      if (canonical) {
        urls.push(`https://api.dexscreener.com/latest/dex/tokens/${encodeURIComponent(canonical)}`);
      }
      urls.push(`https://api.dexscreener.com/latest/dex/search?q=${encodeURIComponent(cleanSym)}`);
    }

    const resps = await Promise.all(
      urls.map((u) => fetchCaData(u, { headers: { accept: "application/json" } }).then((r) => (r.ok ? r.json() : { pairs: [] })).catch(() => ({ pairs: [] }))),
    );
    const allPairs: DexPair[] = [];
    for (const r of resps) {
      const ps = (r as { pairs?: DexPair[] })?.pairs;
      if (Array.isArray(ps)) allPairs.push(...ps);
    }

    // Filter Solana pairs & keep highest-liquidity pair per unique mint
    const byMint = new Map<string, DexPair>();
    for (const p of allPairs) {
      if (p.chainId !== "solana" || !p.baseToken?.address) continue;
      if (isMint && p.baseToken.address !== cleanMint) continue;
      const addr = p.baseToken.address;
      const liq = Number(p.liquidity?.usd ?? 0);
      const prev = byMint.get(addr);
      if (!prev || liq > Number(prev.liquidity?.usd ?? 0)) byMint.set(addr, p);
    }

    const canonicalMint = isSym ? CANONICAL_SYMBOL_MINTS[cleanSym] : cleanMint;
    const sorted = Array.from(byMint.values()).sort((a, b) => {
      if (canonicalMint) {
        const aC = a.baseToken?.address === canonicalMint ? 1 : 0;
        const bC = b.baseToken?.address === canonicalMint ? 1 : 0;
        if (aC !== bC) return bC - aC;
      }
      if (isSym) {
        const aExact = (a.baseToken?.symbol ?? "").toUpperCase() === cleanSym ? 1 : 0;
        const bExact = (b.baseToken?.symbol ?? "").toUpperCase() === cleanSym ? 1 : 0;
        if (aExact !== bExact) return bExact - aExact;
      }
      return Number(b.liquidity?.usd ?? 0) - Number(a.liquidity?.usd ?? 0);
    });

    const picked = sorted.slice(0, isMint ? 1 : 4);
    const primaryPairAddr = picked[0]?.pairAddress ?? null;
    const missingLogoMints = picked.filter((p) => !safeHttps(p.info?.imageUrl)).map((p) => p.baseToken!.address!);
    // Race GeckoTerminal 24h OHLC + CF-edge-cached /api/token-meta in PARALLEL (zero waterfall!)
    const [primaryOhlcv, metaMap] = await Promise.all([
      fetchGeckoOhlcv(primaryPairAddr),
      missingLogoMints.length > 0
        ? fetchCaData(`https://wallet.lping.fun/api/token-meta?mints=${encodeURIComponent(missingLogoMints.join(","))}`, {
            headers: { accept: "application/json" },
            signal: AbortSignal.timeout(1_200),
          })
            .then((r) => (r.ok ? (r.json() as Promise<{ meta?: Record<string, { logoUrl?: string | null }> }>) : null))
            .then((j) => j?.meta ?? {})
            .catch(() => ({} as Record<string, { logoUrl?: string | null }>))
        : Promise.resolve({} as Record<string, { logoUrl?: string | null }>),
    ]);
    const items: TokenIntelItem[] = picked.map((p, idx) => {
      const addr = p.baseToken!.address!;
      const price = p.priceUsd !== undefined ? Number(p.priceUsd) : null;
      const priceNum = price !== null && Number.isFinite(price) ? price : null;
      const deltaPts = synthDeltaPoints(priceNum, p.priceChange);
      const useGecko = idx === 0 && primaryOhlcv.length >= 2;
      const chartPoints = useGecko ? primaryOhlcv : deltaPts;
      return {
        mint: addr,
        symbol: (p.baseToken?.symbol ?? "SPL").slice(0, 14),
        name: (p.baseToken?.name ?? "Solana Token").slice(0, 32),
        logoUrl: safeHttps(p.info?.imageUrl) ?? safeHttps(metaMap[addr]?.logoUrl),
        priceUsd: priceNum,
        change5m: typeof p.priceChange?.m5 === "number" ? p.priceChange.m5 : null,
        change1h: typeof p.priceChange?.h1 === "number" ? p.priceChange.h1 : null,
        change6h: typeof p.priceChange?.h6 === "number" ? p.priceChange.h6 : null,
        change24h: typeof p.priceChange?.h24 === "number" ? p.priceChange.h24 : null,
        liquidityUsd: typeof p.liquidity?.usd === "number" ? p.liquidity.usd : null,
        volume24h: typeof p.volume?.h24 === "number" ? p.volume.h24 : null,
        marketCap: typeof p.marketCap === "number" ? p.marketCap : typeof p.fdv === "number" ? p.fdv : null,
        fdv: typeof p.fdv === "number" ? p.fdv : null,
        buys24h: typeof p.txns?.h24?.buys === "number" ? p.txns.h24.buys : null,
        sells24h: typeof p.txns?.h24?.sells === "number" ? p.txns.h24.sells : null,
        pairCreatedAt: typeof p.pairCreatedAt === "number" ? p.pairCreatedAt : null,
        dexId: p.dexId ?? null,
        pairAddress: p.pairAddress ?? null,
        dexScreenerUrl: safeHttps(p.url),
        tradeUrl: `https://jup.lping.fun/?inputMint=So11111111111111111111111111111111111111112&outputMint=${encodeURIComponent(addr)}`,
        solscanUrl: `https://solscan.io/token/${encodeURIComponent(addr)}`,
        chartPoints,
        chartSource: useGecko ? "gecko-24h" : deltaPts.length >= 2 ? "deltas" : "none",
      };
    });

    let out: TokenIntelResponse;
    if (items.length === 0 && isMint) {
      // Check on-chain whether this base58 pubkey is actually a SPL/T22 mint vs wallet vs program!
      const cfg = await loadWalletConfig(vaultStorage);
      let accOwner: string | null = null;
      let accLamports = 0;
      let accExec = false;
      try {
        const rpcRes = (await fetchCaData(cfg.rpcUrl, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "getAccountInfo",
            params: [cleanMint, { encoding: "base64", dataSlice: { offset: 0, length: 0 } }],
          }),
          signal: AbortSignal.timeout(4_000),
        }).then((r) => r.json())) as { result?: { value?: { owner?: string; lamports?: number; executable?: boolean } | null } };
        const val = rpcRes?.result?.value;
        if (val) {
          accOwner = val.owner ?? null;
          accLamports = Number(val.lamports ?? 0);
          accExec = Boolean(val.executable);
        }
      } catch {
        // leave accOwner null
      }

      const isTokenMint =
        accOwner === "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" ||
        accOwner === "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

      if (isTokenMint) {
        // Fallback to Jupiter v2 token search (catches LSTs like toroSOL & T22 mints DexScreener skips!)
        try {
          const jRes = await fetchCaData(`https://lite-api.jup.ag/tokens/v2/search?query=${encodeURIComponent(cleanMint)}`, {
            headers: { accept: "application/json" },
            signal: AbortSignal.timeout(4_500),
          });
          if (jRes.ok) {
            const rows = (await jRes.json()) as Array<{
              id?: string;
              symbol?: string;
              name?: string;
              icon?: string;
              usdPrice?: number;
              mcap?: number;
              fdv?: number;
              liquidity?: number;
              stats1h?: { priceChange?: number };
              stats6h?: { priceChange?: number };
              stats24h?: { priceChange?: number };
            }>;
            const hit = Array.isArray(rows) ? rows.find((r) => r?.id === cleanMint) : undefined;
            if (hit) {
              const pNum = typeof hit.usdPrice === "number" && Number.isFinite(hit.usdPrice) ? hit.usdPrice : null;
              const deltaPts = synthDeltaPoints(pNum, {
                h24: hit.stats24h?.priceChange,
                h6: hit.stats6h?.priceChange,
                h1: hit.stats1h?.priceChange,
              });
              items.push({
                mint: cleanMint,
                symbol: (hit.symbol ?? "SPL").slice(0, 14),
                name: (hit.name ?? "Solana Token").slice(0, 32),
                logoUrl: safeHttps(hit.icon),
                priceUsd: pNum,
                change5m: null,
                change1h: typeof hit.stats1h?.priceChange === "number" ? hit.stats1h.priceChange : null,
                change6h: typeof hit.stats6h?.priceChange === "number" ? hit.stats6h.priceChange : null,
                change24h: typeof hit.stats24h?.priceChange === "number" ? hit.stats24h.priceChange : null,
                liquidityUsd: typeof hit.liquidity === "number" ? hit.liquidity : null,
                volume24h: null,
                marketCap: typeof hit.mcap === "number" ? hit.mcap : typeof hit.fdv === "number" ? hit.fdv : null,
                fdv: typeof hit.fdv === "number" ? hit.fdv : null,
                buys24h: null,
                sells24h: null,
                pairCreatedAt: null,
                dexId: accOwner === "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb" ? "Token-2022 · JUP" : "SPL · JUP",
                pairAddress: null,
                dexScreenerUrl: null,
                tradeUrl: `https://jup.lping.fun/?inputMint=So11111111111111111111111111111111111111112&outputMint=${encodeURIComponent(cleanMint)}`,
                solscanUrl: `https://solscan.io/token/${encodeURIComponent(cleanMint)}`,
                chartPoints: deltaPts,
                chartSource: deltaPts.length >= 2 ? "deltas" : "none",
              });
            }
          }
        } catch {
          // fall through
        }
        out = {
          ok: true,
          query: cleanMint,
          kind: "mint",
          accountKind: "mint",
          items,
          ...(items.length === 0 ? { error: "Token mint found (no indexed price yet)" } : {}),
        };
      } else if (accExec) {
        out = {
          ok: true,
          query: cleanMint,
          kind: "mint",
          accountKind: "program",
          solBalance: accLamports / 1e9,
          items: [],
        };
      } else {
        out = {
          ok: true,
          query: cleanMint,
          kind: "mint",
          accountKind: "wallet",
          solBalance: accLamports / 1e9,
          items: [],
        };
      }
    } else {
      out = {
        ok: items.length > 0,
        query: isMint ? cleanMint : cleanSym,
        kind: isMint ? "mint" : "symbol",
        ...(items.length > 0 ? { accountKind: "mint" as const } : {}),
        items,
        ...(items.length === 0 ? { error: "No live Solana match found" } : {}),
      };
    }
    tokenIntelCache.set(cacheKey, { ts: Date.now(), data: out });
    return out;
  } catch (e) {
    return {
      ok: false,
      query: isMint ? cleanMint : cleanSym,
      kind: isMint ? "mint" : "symbol",
      items: [],
      error: e instanceof Error ? e.message : "Lookup failed",
    };
  }
}

interface SignerModeState {
  mode: "swig" | "eoa";
  swigAddress?: string | null;
  swigWalletAddress?: string | null;
  roleId?: number;
}

const pendingApprovals = new Map<string, PendingEntry>();
const resolvedApprovalIds = new Set<string>();
function markApprovalResolved(id: string): void {
  resolvedApprovalIds.add(id);
  if (resolvedApprovalIds.size > 50) {
    const oldest = resolvedApprovalIds.values().next().value;
    if (oldest) resolvedApprovalIds.delete(oldest);
  }
}
let autoLockTimer: ReturnType<typeof setTimeout> | null = null;
let autoLockMinutes = 15;

// In-memory MV3 session storage (survives 30s service worker idle sleep, wiped on browser close & lock).
async function persistSessionUnlock(password: string): Promise<void> {
  try {
    await extApi.storage?.session?.set?.({
      [SESSION_UNLOCK_KEY]: { password, unlockedAt: Date.now() },
    });
  } catch {
    // ignore on environments without storage.session
  }
}

async function clearSessionUnlock(): Promise<void> {
  try {
    await extApi.storage?.session?.remove?.([SESSION_UNLOCK_KEY]);
  } catch {
    // ignore
  }
}

async function ensureSessionRestored(): Promise<boolean> {
  if (vault.isUnlocked) return true;
  try {
    const res = await extApi.storage?.session?.get?.([SESSION_UNLOCK_KEY]);
    const rec = res?.[SESSION_UNLOCK_KEY] as { password?: string; unlockedAt?: number } | undefined;
    if (!rec?.password || !rec.unlockedAt) return false;
    const cfg = await loadWalletConfig(vaultStorage);
    const maxAgeMs = Math.max(1, Math.min(120, cfg.autoLockMinutes)) * 60_000;
    if (Date.now() - rec.unlockedAt > maxAgeMs) {
      await clearSessionUnlock();
      return false;
    }
    await vault.unlock(rec.password);
    await resetAutoLock();
    return vault.isUnlocked;
  } catch {
    return false;
  }
}

async function loadSignerMode(): Promise<SignerModeState> {
  try {
    const res = await extApi.storage.local.get([SIGNER_MODE_KEY]);
    const v = res?.[SIGNER_MODE_KEY] as Partial<SignerModeState> | undefined;
    if (v?.mode === "swig" || v?.mode === "eoa") {
      return {
        mode: v.mode,
        swigAddress: v.swigAddress ?? null,
        swigWalletAddress: v.swigWalletAddress ?? null,
        roleId: typeof v.roleId === "number" ? v.roleId : 0,
      };
    }
  } catch {
    // ignore
  }
  return { mode: "eoa" };
}

interface SwigWrapResult {
  wireBytes: Uint8Array;
  wrappedInSwig: boolean;
  extraSigners: Keypair[];
  autoSaved?: boolean;
  autoSaveLamports?: string;
  autoSaveReusedPos?: boolean;
  autoSaveFallback?: string;
}

async function maybeWrapWithSwigSignV2(
  rawWire: Uint8Array,
  payerPubkey: string,
  rpcUrl: string,
  autoSaveOpts?: { enabled: boolean; inBps: number; origin?: string },
  outerPayerPubkey: string = payerPubkey,
  returnForCosign = false,
): Promise<SwigWrapResult> {
  const sm = await loadSignerMode();
  if (sm.mode !== "swig" || !sm.swigAddress || !sm.swigWalletAddress) {
    return { wireBytes: rawWire, wrappedInSwig: false, extraSigners: [] };
  }
  let innerIxs: TransactionInstruction[] = [];
  let alreadySwig = false;
  let targetsSwigWallet = false;
  let v1Config: V1Config | undefined;
  let cosigners: string[] = [];
  let originalPayer = "";
  let unresolvedExternal: string[] = [];
  let sponsorReplaced = false;
  let hadLookupTables = false;

  if (rawWire[0] === V1_VERSION_PREFIX) {
    const p = parseTransactionV1(rawWire);
    v1Config = p.config;
    alreadySwig = p.programIds.includes(SWIG_PROGRAM_ID);
    targetsSwigWallet = p.staticAddresses.includes(sm.swigWalletAddress);
    if (alreadySwig || !targetsSwigWallet) {
      return { wireBytes: rawWire, wrappedInSwig: false, extraSigners: [] };
    }
    const externalSigners = p.signerPubkeys.filter(
      (pk) => pk !== sm.swigWalletAddress && pk !== payerPubkey,
    );
    if (returnForCosign) {
      if (p.signatures.some(sig => sig.some(b => b !== 0))) throw new RetryableApprovalError("Co-sign requests must start unsigned; sign the final outer message.");
      if (p.signerPubkeys[0] !== sm.swigWalletAddress || externalSigners.length < 1) throw new RetryableApprovalError("Co-sign request must contain the connected Swig payer and ephemeral signers.");
      cosigners = externalSigners;
    } else {
      unresolvedExternal = externalSigners;
      originalPayer = p.signerPubkeys[0];
    }
    const isV1Writable = (idx: number) =>
      idx < p.numRequiredSignatures - p.numReadonlySignedAccounts ||
      (idx >= p.numRequiredSignatures && idx < p.numAddresses - p.numReadonlyUnsignedAccounts);
    for (const ix of p.instructions) {
      const pid = p.staticAddresses[ix.programIdIndex];
      if (!pid || pid === "ComputeBudget111111111111111111111111111111") continue;
      innerIxs.push(
        new TransactionInstruction({
          programId: new PublicKey(pid),
          keys: ix.accountIndices.map((idx) => {
            const addr = p.staticAddresses[idx];
            return {
              pubkey: new PublicKey(addr),
              // Forward real signer flags; @swig-wallet/lib compactInstructions clears swig & swigSystemAddress.
              isSigner: idx < p.numRequiredSignatures,
              isWritable: isV1Writable(idx),
            };
          }),
          data: Buffer.from(ix.data),
        }),
      );
    }
  } else {
    const vtx = VersionedTransaction.deserialize(rawWire);
    const msg = vtx.message;
    const keys = msg.staticAccountKeys.map((k) => k.toBase58());
    alreadySwig = keys.includes(SWIG_PROGRAM_ID);
    targetsSwigWallet = keys.includes(sm.swigWalletAddress);
    if (alreadySwig || !targetsSwigWallet) {
      return { wireBytes: rawWire, wrappedInSwig: false, extraSigners: [] };
    }
    const requiredSigners = keys.slice(0, msg.header.numRequiredSignatures);
    const externalSigners = requiredSigners.filter(
      (pk) => pk !== sm.swigWalletAddress && pk !== payerPubkey,
    );
    unresolvedExternal = externalSigners;
    originalPayer = requiredSigners[0];
    const lookups = "addressTableLookups" in msg ? msg.addressTableLookups : [];
    if (lookups.length > 0) {
      // Jupiter v0 routing transactions routinely use ALTs. Resolve from the
      // same production RPC, then compile full verified account metas into V1.
      if (!["https://jup.ag","https://www.jup.ag"].includes(autoSaveOpts?.origin ?? "")) {
        throw new RetryableApprovalError("ALT-compressed dApp tx requires a supported Swig route.");
      }
      const conn = new Connection(rpcUrl, "confirmed");
      const tables = await Promise.all(lookups.map(async l => {
        const table = (await conn.getAddressLookupTable(l.accountKey)).value;
        if (!table || !table.key.equals(l.accountKey) ||
            [...l.writableIndexes,...l.readonlyIndexes].some(i => i >= table.state.addresses.length)) {
          throw new RetryableApprovalError("Jupiter lookup table missing or invalid. Refresh quote and retry.");
        }
        return table;
      }));
      const loaded = msg.getAccountKeys({addressLookupTableAccounts:tables});
      keys.length = 0;
      for (let i=0;i<loaded.length;i++) {
        const pk = loaded.get(i);
        if (!pk) throw new RetryableApprovalError("Jupiter ALT account missing.");
        keys.push(pk.toBase58());
      }
      hadLookupTables = true;
    }
    for (const ix of msg.compiledInstructions) {
      const pid = keys[ix.programIdIndex];
      if (!pid || pid === "ComputeBudget111111111111111111111111111111") continue;
      innerIxs.push(
        new TransactionInstruction({
          programId: new PublicKey(pid),
          keys: ix.accountKeyIndexes.map((idx) => ({
            pubkey: new PublicKey(keys[idx]),
            isSigner: idx < msg.header.numRequiredSignatures,
            isWritable: msg.isAccountWritable(idx),
          })),
          data: Buffer.from(ix.data),
        }),
      );
    }
  }

  if (unresolvedExternal.length) {
    const replacement = replaceFeeOnlySponsor({
      inner: innerIxs, externalSigners: unresolvedExternal, originalPayer,
      replacementPayer: outerPayerPubkey, origin: autoSaveOpts?.origin,
    });
    if (!replacement) {
      if (JUP_ORIGINS.includes(autoSaveOpts?.origin ?? "") && !returnForCosign) {
        const candidates=innerIxs.filter(ix=>[JUP6,RFQ].includes(ix.programId.toBase58()));
        if(candidates.length===1 && (candidates[0].programId.toBase58()===RFQ || unresolvedExternal.includes(ATTEST))) {
          throw new JupiterReplacementRequired(innerIxs,unresolvedExternal);
        }
      }
      const ext = unresolvedExternal[0];
      const uses = innerIxs.filter(ix=>ix.keys.some(k=>k.pubkey.toBase58()===ext)).map(ix=>ix.programId.toBase58());
      throw new RetryableApprovalError(
        `${["https://jup.ag","https://www.jup.ag"].includes(autoSaveOpts?.origin ?? "") ? "Jupiter Ultra" : "This dApp"} requires external signer ${ext}: ${ext===originalPayer ? "the original transaction fee payer also participates in instructions that cannot safely be reassigned" : "an additional authorization, not the fee payer (e.g. RFQ counterparty)"}; ${uses.length ? "programs: "+[...new Set(uses)].join(", ") : "no safely replaceable signer role"}. Nothing signed. Locked LP position is unrelated. For Jupiter, ensure enough SOL for a non-sponsored AMM route and refresh the quote.`);
    }
    innerIxs = replacement.instructions;
    sponsorReplaced = true;
  }

  if (innerIxs.length === 0) {
    return { wireBytes: rawWire, wrappedInSwig: false, extraSigners: [] };
  }

  try { checkAdditionalPayer(decodeTxSummary(rawWire), payerPubkey, outerPayerPubkey); }
  catch (e) { throw new RetryableApprovalError(e instanceof Error ? e.message : "Invalid additional fee payer"); }

  async function validateWrapped(wire: Uint8Array, sim: Awaited<ReturnType<typeof simulateTx>>) {
    const decoded = decodeTxSummary(wire);
    if (returnForCosign) {
      const expected = new Set([payerPubkey, outerPayerPubkey, ...cosigners]);
      if (decoded.signerPubkeys.length !== expected.size || decoded.signerPubkeys.some(pk => !expected.has(pk))) {
        throw new RetryableApprovalError("Swig wrapper changed the required co-signer set.");
      }
    }
    if (sponsorReplaced && sim.ok &&
        (sim.payerDeltaLamports === null || sim.payerDeltaLamports < -estimatedSwigFee(decoded))) {
      throw new RetryableApprovalError("Replacing Jupiter's fee sponsor would require rent or other SOL debits beyond network fees. Nothing signed. Retry without sponsorship or with already-created token accounts.");
    }
    try { verifySwigFeePayer(decoded, payerPubkey, outerPayerPubkey, sim); }
    catch (e) { throw new RetryableApprovalError(e instanceof Error ? e.message : "Invalid fee payer"); }
    if (!sim.ok && /InsufficientFundsForFee/i.test(sim.err ?? "")) {
      const conn = new Connection(rpcUrl, "confirmed");
      const info = await conn.getAccountInfo(new PublicKey(outerPayerPubkey), "confirmed").catch(() => null);
      throw new RetryableApprovalError(
        `InsufficientFundsForFee: fee payer ${outerPayerPubkey} has ${info?.lamports ?? "unknown"} lamports; estimated network fee ${estimatedSwigFee(decoded)} lamports. Fund this signing account or explicitly select another vault fee payer. Swig mode unchanged.`,
      );
    }
  }

  const alreadyLpZap = innerIxs.some((ix) => ix.programId.toBase58() === LP_ZAP_PROGRAM_ID);
  const isLpingOrigin = Boolean(autoSaveOpts?.origin && /\.?lping\.fun$/i.test(new URL(autoSaveOpts.origin).hostname));
  let autoSaveFallback: string | undefined;

  // Optional default-ON atomic side-by-side Auto-Save (lp-zap Tag 3 Memo noop -> Orca DNxvuj9c 12Nq lock forever!)
  if (!returnForCosign && autoSaveOpts?.enabled && autoSaveOpts.inBps > 0 && !alreadyLpZap && !isLpingOrigin) {
    try {
      const grossSol = inferGrossWsolFromInnerIxs(innerIxs, sm.swigWalletAddress);
      const append = await buildSwigAutoSaveAppendIxs({
        rpcUrl,
        swigWallet: sm.swigWalletAddress,
        grossSolLamports: grossSol,
        inBps: autoSaveOpts.inBps,
      });
      if (append) {
        const combined = await buildSwigSignTx({
          swigAddress: sm.swigAddress,
          payer: outerPayerPubkey,
          roleId: sm.roleId ?? 0,
          innerInstructions: [...innerIxs, ...append.instructions],
          rpcUrl,
          format: "v1",
          v1Config: {
            ...v1Config,
            computeUnitLimit: Math.max(v1Config?.computeUnitLimit ?? 0, 800_000),
            loadedAccountsDataSizeLimit: 67_108_864,
          },
        });
        if (combined.wireBytes.length <= V1_MAX_TX_BYTES) {
          const simC = await simulateTx(combined.wireBytes, { rpcUrl, swigAddress: sm.swigAddress });
          await validateWrapped(combined.wireBytes, simC);
          if (simC.ok) {
            return {
              wireBytes: combined.wireBytes,
              wrappedInSwig: true,
              extraSigners: append.extraSigners,
              autoSaved: true,
              autoSaveLamports: append.lockLamports.toString(),
              autoSaveReusedPos: append.reusedPos,
            };
          }
          autoSaveFallback = simC.err ?? "Auto-Save sim failed";
        } else {
          autoSaveFallback = "Exceeds 4,096 B with Auto-Save";
        }
      }
    } catch (e) {
      autoSaveFallback = e instanceof Error ? e.message : "Auto-Save skipped";
    }
  }

  const wrapped = await buildSwigSignTx({
    swigAddress: sm.swigAddress,
    payer: outerPayerPubkey,
    roleId: sm.roleId ?? 0,
    innerInstructions: innerIxs,
    rpcUrl,
    format: rawWire[0] === V1_VERSION_PREFIX || hadLookupTables ? "v1" : "v0",
    v1Config,
  });
  const sim = await simulateTx(wrapped.wireBytes, { rpcUrl, swigAddress: sm.swigAddress });
  await validateWrapped(wrapped.wireBytes, sim);
  if (!sim.ok) {
    throw new RetryableApprovalError(`Swig signV2 sim failed: ${sim.err ?? "unknown error"}`);
  }
  return {
    wireBytes: wrapped.wireBytes,
    wrappedInSwig: true,
    extraSigners: [],
    autoSaved: false,
    autoSaveFallback,
  };
}

async function prepareReplacement(entry: PendingEntry, err: JupiterReplacementRequired, msg: Extract<PopupMessage,{type:"swig:resolveApproval"}>) {
  const approval=entry.approval;
  if(!JUP_ORIGINS.includes(approval.origin)||approval.returnForCosign||approval.txsBase64?.length!==1||approval.kind==="signAllTransactions"||!withinBridgeTimeout(approval.createdAt,Date.now())) throw new Error("Only a live single Jupiter swap may be replaced.");
  await verifySelection(approval);
  const cfg=await loadWalletConfig(vaultStorage), sm=await loadSignerMode(), authority=vault.getActiveAccount().pubkey;
  if(sm.mode!=="swig"||!sm.swigWalletAddress||sm.swigWalletAddress!==approval.expectedAccount) throw new Error(RECONNECT);
  const payer=msg.feePayerPubkey||authority;
  if(payer!==authority&&!vault.listPublicAccounts().some(a=>a.kind==="keypair"&&a.pubkey===payer)) throw new Error("Choose an approved vault fee payer.");
  const conn=new Connection(cfg.rpcUrl,"confirmed");
  const route=err.instructions.find(ix=>[JUP6,RFQ].includes(ix.programId.toBase58()))!;
  // Refuse unrelated original operations instead of dropping them during requote.
  const allowed=new Set([JUP6,RFQ,"11111111111111111111111111111111","ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL","TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA","TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"]);
  if(err.instructions.some(ix=>!allowed.has(ix.programId.toBase58()))) throw new Error("Jupiter transaction contains unrelated operations; cannot replace the entire message.");
  const intent=await parseIntent(route,sm.swigWalletAddress,conn);
  const originalPayer=decodeTxSummary(decodeBase64(approval.txsBase64![0])).feePayer;
  for(const ix of err.instructions) if(ix!==route) validateAncillary(ix,intent,originalPayer);
  const fresh=await fetchReplacement(intent,conn);
  const {blockhash}=await conn.getLatestBlockhash("confirmed");
  const raw=compileUnsignedTransactionV1(intent.taker,blockhash,fresh.ixs.map(ix=>({programId:ix.programId.toBase58(),keys:ix.keys.map(k=>({address:k.pubkey.toBase58(),isSigner:k.isSigner,isWritable:k.isWritable})),data:new Uint8Array(ix.data)})),{computeUnitLimit:800000,loadedAccountsDataSizeLimit:67108864});
  const rawSim=await simulateTx(raw.wireBytes,{rpcUrl:cfg.rpcUrl,swigAddress:sm.swigWalletAddress});
  const wrapped=await maybeWrapWithSwigSignV2(raw.wireBytes,authority,cfg.rpcUrl,{enabled:msg.autoSave??true,inBps:msg.autoSaveInBps??45,origin:approval.origin},payer,false);
  if(!wrapped.wrappedInSwig) throw new Error("Replacement could not use connected Swig.");
  const summary=decodeTxSummary(wrapped.wireBytes);
  const sim=await simulateTx(wrapped.wireBytes,{rpcUrl:cfg.rpcUrl,swigAddress:sm.swigWalletAddress});
  if(!sim.ok) throw new Error("Replacement simulation failed: "+(sim.err??"unknown"));
  verifySwigFeePayer(summary,authority,payer,sim);
  const expiresAt=Math.min(Date.now()+25_000,approval.createdAt+180_000);
  const preview:RequotePreview={...intent,id:crypto.randomUUID(),output:fresh.out,minimum:fresh.min,oldSlippageBps:intent.slippageBps,slippageBps:fresh.bps,feePayer:payer,feeLamports:estimatedSwigFee(summary).toString(),payerDelta:sim.payerDeltaLamports?.toString()??"Unavailable",rawSim:rawSim.ok?"Passed":rawSim.err??"Raw simulation failed",savings:wrapped.autoSaved?`${wrapped.autoSaveLamports} lamports locked atomically`:wrapped.autoSaveFallback?`Not applied: ${wrapped.autoSaveFallback}`:"Not applied",expiresAt,route:fresh.route};
  entry.replacement={preview,wrapped,authority,payer,rpcUrl:cfg.rpcUrl};return preview;
}

async function approveReplacement(entry:PendingEntry,id:string) {
  const p=entry.replacement;
  if(!p||p.preview.id!==id||Date.now()>=p.preview.expiresAt||!withinBridgeTimeout(entry.approval.createdAt,Date.now())) {entry.replacement=undefined;throw new RetryableApprovalError("Replacement quote expired. Prepare a fresh quote; nothing signed.");}
  await verifySelection(entry.approval);
  const mode=await loadSignerMode(); const cfg=await loadWalletConfig(vaultStorage);
  if(mode.mode!=="swig"||mode.swigWalletAddress!==p.preview.taker||vault.getActiveAccount().pubkey!==p.authority||cfg.rpcUrl!==p.rpcUrl) throw new RetryableApprovalError(RECONNECT);
  const summary=decodeTxSummary(p.wrapped.wireBytes);
  const valid=await new Connection(p.rpcUrl,"confirmed").isBlockhashValid(summary.recentBlockhash,{commitment:"confirmed"});
  if(!valid.value) {entry.replacement=undefined;throw new RetryableApprovalError("Replacement blockhash expired. Prepare a fresh quote; nothing signed.");}
  const sim=await simulateTx(p.wrapped.wireBytes,{rpcUrl:p.rpcUrl,swigAddress:mode.swigWalletAddress});
  if(!sim.ok) throw new RetryableApprovalError("Reviewed replacement no longer simulates: "+(sim.err??"unknown"));
  verifySwigFeePayer(summary,p.authority,p.payer,sim);await verifySelection(entry.approval);
  let signed=await signWireTransaction(p.wrapped.wireBytes,vault.getActiveKeypair());
  if(p.payer!==p.authority) signed=await signWireTransaction(signed,vault.getFeePayerKeypair(p.payer));
  for(const signer of p.wrapped.extraSigners) signed=await signWireTransaction(signed,signer);
  const sent=await sendAndConfirmWire(signed,p.rpcUrl);
  return {directBroadcast:true,replacement:true,signature:sent.signature,slot:sent.slot,solscanUrl:`https://solscan.io/tx/${sent.signature}`,autoSaved:Boolean(p.wrapped.autoSaved),autoSaveLamports:p.wrapped.autoSaveLamports,autoSaveFallback:p.wrapped.autoSaveFallback};
}

async function resetAutoLock(): Promise<void> {
  if (autoLockTimer) clearTimeout(autoLockTimer);
  if (!vault.isUnlocked) return;
  autoLockTimer = setTimeout(() => {
    vault.lock();
    void clearSessionUnlock();
  }, autoLockMinutes * 60_000);
}

async function getConnectedOrigins(): Promise<string[]> {
  try {
    const res = await extApi.storage.local.get([EXT_STORAGE_CONNECTED_ORIGINS_KEY]);
    const list = res[EXT_STORAGE_CONNECTED_ORIGINS_KEY];
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

async function addConnectedOrigin(origin: string): Promise<void> {
  const cur = await getConnectedOrigins();
  if (!cur.includes(origin)) {
    cur.push(origin);
    await extApi.storage.local.set({ [EXT_STORAGE_CONNECTED_ORIGINS_KEY]: cur });
  }
}

async function removeConnectedOrigin(origin: string): Promise<void> {
  const cur = await getConnectedOrigins();
  await extApi.storage.local.set({
    [EXT_STORAGE_CONNECTED_ORIGINS_KEY]: cur.filter((x) => x !== origin),
  });
}

function makeApprovalId(): string {
  const buf = new Uint8Array(12);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
}

function makeReply(id: string, ok: boolean, result?: unknown, error?: string): BridgeResponse {
  return {
    channel: EXT_BRIDGE_CHANNEL,
    direction: "ext-to-page",
    id,
    ok,
    result,
    error,
  };
}

async function openApprovalWindow(approvalId: string): Promise<number | undefined> {
  const url = extApi.runtime.getURL(`popup.html?approval=${encodeURIComponent(approvalId)}`);
  try {
    const win = await extApi.windows.create({
      url,
      type: "popup",
      width: 396,
      height: 640,
      focused: true,
    });
    return win?.id;
  } catch {
    return undefined;
  }
}

function enqueueApproval(approval: PendingApproval): Promise<BridgeResponse> {
  return new Promise((resolve) => {
    const entry: PendingEntry = { approval, resolve };
    pendingApprovals.set(approval.id, entry);
    void openApprovalWindow(approval.id).then((winId) => {
      if (winId === undefined) {
        pendingApprovals.delete(approval.id);
        resolve(makeReply(approval.id, false, undefined, "Could not open Savings Wallet. Retry the request."));
        return;
      }
      entry.windowId = winId;
    });
  });
}

// Recheck after asynchronous simulation/approval. The public Swig address alone
// does not identify the underlying account that pays and signs.
async function verifySelection(approval: PendingApproval): Promise<void> {
  const [mode, origins] = await Promise.all([loadSignerMode(), getConnectedOrigins()]);
  if (!approval.internalTrade && !origins.includes(approval.origin)) throw new Error(RECONNECT);
  const payer = vault.isUnlocked ? vault.getActiveAccount().pubkey : (await vault.getPublicPreview())?.activePubkey;
  checkSigner(approval.expectedAccount, mode, payer, approval.kind === "signMessage");
  if (!payer || (approval.expectedPayer && approval.expectedPayer !== payer)) throw new Error(RECONNECT);
  approval.expectedPayer = payer;
}

async function executeApprovedAction(
  approval: PendingApproval,
  autoSaveOpts?: { enabled: boolean; inBps: number },
  approvedFeePayer?: string,
): Promise<unknown> {
  const cfg = await loadWalletConfig(vaultStorage);
  await ensureSessionRestored();
  if (!vault.isUnlocked) {
    throw new Error("Vault is locked — unlock Savings Wallet before approving");
  }
  await resetAutoLock();
  const active = vault.getActiveAccount();
  const signerMode = await loadSignerMode();

  if (approval.kind === "connect") {
    await addConnectedOrigin(approval.origin);
    const connectPk = connectedAddress(signerMode, active.pubkey);
    return { publicKey: connectPk, swigAddress: signerMode.swigAddress ?? active.swigAddress ?? null };
  }

  if (approval.kind === "requestAppSession") {
    const check = validateAppSessionRequest(approval.appId ?? "", approval.origin);
    if (!check.ok) throw new Error(check.error);
    await addConnectedOrigin(approval.origin);
    return {
      approved: true,
      appId: check.scope.id,
      origin: approval.origin,
      originWarning: check.originWarning,
      scope: check.scope,
      activePubkey: active.pubkey,
      swigAddress: active.swigAddress ?? null,
    };
  }

  await verifySelection(approval);
  if (active.pubkey !== approval.expectedPayer) throw new Error(RECONNECT);
  const keypair = vault.getActiveKeypair();
  const feePayerPubkey = approvedFeePayer || active.pubkey;
  const alternatePayer = feePayerPubkey !== active.pubkey;
  if (alternatePayer && (signerMode.mode !== "swig" || approval.kind === "signMessage" ||
      approval.kind === "signAllTransactions" || (approval.txsBase64?.length ?? 0) !== 1)) {
    throw new RetryableApprovalError("An additional fee payer is available only for a single Swig transaction.");
  }
  if (alternatePayer && !vault.listPublicAccounts().some(a => a.kind === "keypair" && a.pubkey === feePayerPubkey)) {
    throw new RetryableApprovalError("Select a signing account in this vault as fee payer.");
  }
  async function signApprovedWrapped(wrapped: SwigWrapResult): Promise<Uint8Array> {
    if (alternatePayer && !wrapped.wrappedInSwig) throw new RetryableApprovalError("Additional payer cannot sign an unwrapped transaction.");
    await verifySelection(approval);
    let signed = await signWireTransaction(wrapped.wireBytes, keypair);
    if (alternatePayer) {
      const feeKeypair = vault.getFeePayerKeypair(feePayerPubkey);
      signed = await signWireTransaction(signed, feeKeypair);
    }
    for (const signer of wrapped.extraSigners) signed = await signWireTransaction(signed, signer);
    return signed;
  }

  if (approval.kind === "signMessage") {
    const msg = decodeBase64(approval.messageBase64 ?? "");
    const sig = await signMessageWithKeypair(keypair, msg);
    return { signatureBase64: encodeBase64(sig) };
  }

  const txs = (approval.txsBase64 ?? []).map((b64) => decodeBase64(b64));
  if (txs.length === 0) throw new Error("Missing transaction payload");

  if (
    approval.kind === "signTransaction" ||
    approval.kind === "signAllTransactions" ||
    approval.kind === "signTransactionV1"
  ) {
    const signed: string[] = [];
    for (const raw of txs) {
      const wrapped = await maybeWrapWithSwigSignV2(raw, active.pubkey, cfg.rpcUrl, {
        enabled: autoSaveOpts?.enabled ?? true,
        inBps: autoSaveOpts?.inBps ?? 45,
        origin: approval.origin,
      }, feePayerPubkey, approval.returnForCosign === true);
      if (approval.returnForCosign && !wrapped.wrappedInSwig) {
        if (signerMode.mode === "swig") throw new RetryableApprovalError("Co-sign request must wrap the connected Swig wallet.");
        const sim = await simulateTx(wrapped.wireBytes, { rpcUrl: cfg.rpcUrl });
        if (!sim.ok) throw new RetryableApprovalError("Co-sign simulation failed: " + (sim.err ?? "unknown error"));
      }
      const s = await signApprovedWrapped(wrapped);
      if (approval.returnForCosign) return { signedTransactionBase64: encodeBase64(s) };
      if (wrapped.wrappedInSwig) {
        if (txs.length > 1) {
          throw new RetryableApprovalError(
            "Batch signAllTransactions requires EOA mode — switch signer or sign 1 tx at a time.",
          );
        }
        // dApps like jup.ag reject modified messageBytes on signTransaction; broadcast Swig signV2 directly!
        await verifySelection(approval);
        const sent = await sendAndConfirmWire(s, cfg.rpcUrl);
        return {
          directBroadcast: true,
          signature: sent.signature,
          slot: sent.slot,
          solscanUrl: `https://solscan.io/tx/${sent.signature}`,
          autoSaved: Boolean(wrapped.autoSaved),
          autoSaveLamports: wrapped.autoSaveLamports,
          autoSaveReusedPos: wrapped.autoSaveReusedPos,
          autoSaveFallback: wrapped.autoSaveFallback,
        };
      }
      signed.push(encodeBase64(s));
    }
    if (approval.kind === "signTransactionV1") {
      return { signedTransactionBase64: signed[0] };
    }
    return { signedTransactionsBase64: signed };
  }

  if (approval.kind === "signAndSendTransaction" || approval.kind === "signAndSendTransactionV1") {
    const wrapped = await maybeWrapWithSwigSignV2(txs[0], active.pubkey, cfg.rpcUrl, {
      enabled: autoSaveOpts?.enabled ?? true,
      inBps: autoSaveOpts?.inBps ?? 45,
      origin: approval.origin,
    }, feePayerPubkey);
    const signed = await signApprovedWrapped(wrapped);
    await verifySelection(approval);
    const sent = await sendAndConfirmWire(signed, cfg.rpcUrl);
    return {
      signature: sent.signature,
      slot: sent.slot,
      autoSaved: Boolean(wrapped.autoSaved),
      autoSaveLamports: wrapped.autoSaveLamports,
    };
  }

  throw new Error(`Unsupported approval kind: ${approval.kind}`);
}

async function handleBridgeRequest(origin: string, req: BridgeRequest): Promise<BridgeResponse> {
  if (!origin || !/^https?:\/\//i.test(origin)) {
    return makeReply(req.id, false, undefined, "Invalid sender origin");
  }

  if (req.method === "getStatus") {
    const [hasVault, origins] = await Promise.all([vault.exists(), getConnectedOrigins()]);
    const connected = origins.includes(origin);
    const payer = connected && vault.isUnlocked ? vault.getActiveAccount().pubkey : null;
    return makeReply(req.id, true, {
      hasVault,
      unlocked: vault.isUnlocked,
      connected,
      activePubkey: payer ? connectedAddress(await loadSignerMode(), payer) : null,
    });
  }

  if (req.method === "disconnect") {
    await removeConnectedOrigin(origin);
    for (const [id, entry] of pendingApprovals) {
      if (entry.approval.origin !== origin || entry.inFlight) continue;
      pendingApprovals.delete(id);
      markApprovalResolved(id);
      entry.resolve(makeReply(id, false, undefined, RECONNECT));
      if (entry.windowId !== undefined) void extApi.windows.remove(entry.windowId).catch(() => {});
    }
    return makeReply(req.id, true, { disconnected: true });
  }

  await ensureSessionRestored();

  if (req.method === "connect") {
    const origins = await getConnectedOrigins();
    if (origins.includes(origin) && vault.isUnlocked) {
      const sm = await loadSignerMode();
      const connectPk = connectedAddress(sm, vault.getActiveAccount().pubkey);
      return makeReply(req.id, true, {
        publicKey: connectPk,
        swigAddress: sm.swigAddress ?? vault.getActiveAccount().swigAddress ?? null,
      });
    }
    if (req.params?.onlyIfTrusted) {
      return makeReply(req.id, false, undefined, "Origin not trusted or vault locked");
    }
    return enqueueApproval({
      id: makeApprovalId(),
      kind: "connect",
      origin,
      createdAt: Date.now(),
    }).then((res) => ({ ...res, id: req.id }));
  }

  if (req.method === "requestAppSession") {
    const appId = String(req.params?.appId ?? "");
    const check = validateAppSessionRequest(appId, origin);
    if (!check.ok) {
      return makeReply(req.id, false, undefined, check.error);
    }
    return enqueueApproval({
      id: makeApprovalId(),
      kind: "requestAppSession",
      origin,
      createdAt: Date.now(),
      appId: check.scope.id,
    }).then((res) => ({ ...res, id: req.id }));
  }

  // All signing methods require an already-connected origin!
  const origins = await getConnectedOrigins();
  if (!origins.includes(origin)) {
    return makeReply(req.id, false, undefined, "Origin not connected — call connect() first");
  }

  // Stop Jupiter Ultra auto-retry loops immediately after a direct Swig broadcast confirmed on-chain!
  const recent = recentDirectBroadcasts.get(origin);
  if (
    recent &&
    Date.now() - recent.ts < 8_000 &&
    (req.method === "signTransaction" || req.method === "signTransactionV1" || req.method === "signAllTransactions")
  ) {
    return makeReply(
      req.id,
      false,
      undefined,
      `User rejected the request. (Swig already confirmed: https://solscan.io/tx/${recent.sig})`,
    );
  }

  const kind = req.method as ApprovalKind;
  const returnForCosign = req.params?.returnForCosign === true;
  if (returnForCosign && (kind !== "signTransactionV1" || !["https://jup.lping.fun", "https://vault.lping.fun", "https://arena.lping.fun"].includes(origin))) {
    return makeReply(req.id, false, undefined, "Co-signing is restricted to first-party LP swap/lock applications.");
  }
  const approval: PendingApproval = {
    id: makeApprovalId(),
    kind,
    origin,
    createdAt: Date.now(),
    expectedAccount: req.params?.expectedAccount,
    ...(returnForCosign ? { returnForCosign: true as const } : {}),
  };
  await verifySelection(approval);

  if (kind === "signMessage") {
    if (!req.params?.messageBase64) return makeReply(req.id, false, undefined, "Missing messageBase64");
    approval.messageBase64 = req.params.messageBase64;
  } else if (kind === "signAllTransactions") {
    if (!Array.isArray(req.params?.txsBase64) || req.params.txsBase64.length === 0) {
      return makeReply(req.id, false, undefined, "Missing txsBase64");
    }
    approval.txsBase64 = req.params.txsBase64;
  } else {
    const b64 = req.params?.txBase64 ?? req.params?.txsBase64?.[0];
    if (!b64) return makeReply(req.id, false, undefined, "Missing txBase64");
    approval.txsBase64 = [b64];
  }

  for (const encoded of approval.txsBase64 ?? []) {
    if (returnForCosign) {
      const summary = decodeTxSummary(decodeBase64(encoded));
      if (summary.version !== 1 || summary.preSignedIndexes.length || summary.numRequiredSignatures < 2 || summary.feePayer !== approval.expectedAccount) {
        return makeReply(req.id, false, undefined, "Co-sign request must be an unsigned v1 transaction with the connected payer and ephemeral signer(s).");
      }
    }
    checkTransactionAccount(
      approval.expectedAccount, approval.expectedPayer, decodeTxSummary(decodeBase64(encoded)), SWIG_PROGRAM_ID,
    );
  }

  // Sim-gated Backpack-style auto-approve for tx signing (NEVER skips simulateTx!).
  const isTxSign =
    kind === "signTransaction" ||
    kind === "signAllTransactions" ||
    kind === "signAndSendTransaction" ||
    kind === "signTransactionV1" ||
    kind === "signAndSendTransactionV1";
  if (isTxSign && vault.isUnlocked && approval.txsBase64?.length) {
    const cfg = await loadWalletConfig(vaultStorage);
    const sm = await loadSignerMode();
    const isDirectSignOnly =
      kind === "signTransaction" || kind === "signTransactionV1" || kind === "signAllTransactions";
    const ruleActive =
      !returnForCosign && !(sm.mode === "swig" && (isDirectSignOnly || ["https://jup.ag","https://www.jup.ag"].includes(origin))) &&
      Boolean(cfg.autoApproveGlobal || cfg.autoApproveOrigins[origin]?.enabled);
    if (ruleActive) {
      const swigAddress = vault.getActiveAccount().swigAddress;
      let allPass = true;
      for (const b64 of approval.txsBase64) {
        const sim = await simulateTx(decodeBase64(b64), { rpcUrl: cfg.rpcUrl, swigAddress });
        const verdict = evaluateAutoApprove(cfg, origin, sim);
        if (!verdict.allow) {
          allPass = false;
          break;
        }
      }
      if (allPass) {
        try {
          const result = await executeApprovedAction(approval);
          return makeReply(req.id, true, result);
        } catch (e) {
          if(!(e instanceof JupiterReplacementRequired)) return makeReply(req.id, false, undefined, e instanceof Error ? e.message : "Auto-approve execution failed");
          // Real counterparty substitution always requires explicit replacement review.
        }
      }
    }
  }

  await verifySelection(approval);
  return enqueueApproval(approval).then((res) => ({ ...res, id: req.id }));
}

async function getBackgroundState(): Promise<PopupBackgroundState> {
  const hasVault = await vault.exists();
  const preview = await vault.getPublicPreview();
  const cfg = await loadWalletConfig(vaultStorage);
  autoLockMinutes = cfg.autoLockMinutes;
  const origins = await getConnectedOrigins();
  const sm = await loadSignerMode();
  const caLinksEnabled = await loadCaLinksEnabled().catch(() => false);
  return {
    hasVault,
    unlocked: vault.isUnlocked,
    activePubkey: vault.isUnlocked ? vault.getActiveAccount().pubkey : preview?.activePubkey ?? null,
    feePayerOptions: vault.isUnlocked ? vault.listPublicAccounts().filter(a => a.kind === "keypair").map(a => ({pubkey: a.pubkey, label: a.label})) : [],
    activeSwigAddress: vault.isUnlocked ? vault.getActiveAccount().swigAddress ?? null : null,
    pendingCount: pendingApprovals.size,
    pendingApprovals: Array.from(pendingApprovals.values()).map((e) => e.approval),
    connectedOrigins: origins,
    rpcUrl: cfg.rpcUrl,
    autoLockMinutes: cfg.autoLockMinutes,
    autoApproveGlobal: cfg.autoApproveGlobal,
    autoApproveOrigins: cfg.autoApproveOrigins,
    signerMode: sm.mode,
    swigWalletAddress: sm.swigWalletAddress ?? null,
    caLinksEnabled,
  };
}

async function fetchQuickQuote(outputMint: string, amountLamports: string) {
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(outputMint) || !/^\d{4,14}$/.test(amountLamports)) {
    return { ok: false, error: "Invalid quote params" };
  }
  if (outputMint === SOL_MINT) return { ok: false, error: "Choose a non-SOL token" };
  try {
    const q = (await fetchCaData(
      `https://lite-api.jup.ag/swap/v1/quote?inputMint=${SOL_MINT}&outputMint=${encodeURIComponent(outputMint)}&amount=${amountLamports}&slippageBps=150`,
      { headers: { accept: "application/json" } },
    ).then((r) => r.json())) as {
      outAmount?: string;
      priceImpactPct?: string;
      routePlan?: Array<{ swapInfo?: { label?: string } }>;
      error?: string;
    };
    if (!q?.outAmount) return { ok: false, error: q?.error || "No Jupiter route" };
    return {
      ok: true,
      outAmount: q.outAmount,
      priceImpactPct: q.priceImpactPct ? Number(q.priceImpactPct) : null,
      route: q.routePlan?.map((r) => r.swapInfo?.label).filter(Boolean).slice(0, 2).join(" → ") || "JUP6",
      quote: q,
    };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Quote failed" };
  }
}

async function handleQuickTrade(outputMint: string, amountLamports: string, inBps = 45) {
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(outputMint) || !/^\d{4,14}$/.test(amountLamports)) {
    return { ok: false, error: "Invalid trade params" };
  }
  if (BigInt(amountLamports) > 50_000_000_000n) {
    return { ok: false, error: "Quick trade capped at 50 SOL" };
  }
  const hasVault = await vault.exists();
  if (!hasVault) return { ok: false, error: "Create or unlock Savings Wallet first" };
  const preview = await vault.getPublicPreview();
  const sm = await loadSignerMode();
  const userPk =
    sm.mode === "swig" && sm.swigWalletAddress
      ? sm.swigWalletAddress
      : vault.isUnlocked
        ? vault.getActiveAccount().pubkey
        : preview?.activePubkey;
  if (!userPk) return { ok: false, error: "No active wallet — open Savings Wallet" };

  const qRes = await fetchQuickQuote(outputMint, amountLamports);
  if (!qRes.ok || !("quote" in qRes)) {
    return { ok: false, error: qRes.error || "No route" };
  }
  const cfg = await loadWalletConfig(vaultStorage);
  const si = (await fetchCaData("https://lite-api.jup.ag/swap/v1/swap-instructions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      quoteResponse: qRes.quote,
      userPublicKey: userPk,
      wrapAndUnwrapSol: true,
    }),
  }).then((r) => r.json())) as {
    setupInstructions?: Array<{ programId: string; accounts: Array<{ pubkey: string; isSigner: boolean; isWritable: boolean }>; data: string }>;
    swapInstruction?: { programId: string; accounts: Array<{ pubkey: string; isSigner: boolean; isWritable: boolean }>; data: string };
    cleanupInstruction?: { programId: string; accounts: Array<{ pubkey: string; isSigner: boolean; isWritable: boolean }>; data: string };
    error?: string;
  };
  if (!si?.swapInstruction) return { ok: false, error: si?.error || "Failed to build swap" };
  const toRaw = (x: { programId: string; accounts: Array<{ pubkey: string; isSigner: boolean; isWritable: boolean }>; data: string }) => ({
    programId: x.programId,
    keys: x.accounts.map((a) => ({ address: a.pubkey, isSigner: a.isSigner, isWritable: a.isWritable })),
    data: decodeBase64(x.data),
  });
  const ixs = [
    ...(si.setupInstructions ?? []).map(toRaw),
    toRaw(si.swapInstruction),
    ...(si.cleanupInstruction ? [toRaw(si.cleanupInstruction)] : []),
  ];
  const bhResp = (await fetchCaData(cfg.rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getLatestBlockhash", params: [{ commitment: "confirmed" }] }),
  }).then((r) => r.json())) as { result?: { value?: { blockhash?: string } } };
  const blockhash = bhResp?.result?.value?.blockhash;
  if (!blockhash) return { ok: false, error: "RPC blockhash unavailable" };

  const compiled = compileUnsignedTransactionV1(userPk, blockhash, ixs, {
    computeUnitLimit: 400_000,
    loadedAccountsDataSizeLimit: 67_108_864,
  });
  const approvalId = makeApprovalId();
  const origin = "https://quick-trade.solana";
  const reply = await enqueueApproval({
    id: approvalId,
    kind: "signAndSendTransactionV1",
    origin,
    createdAt: Date.now(),
    internalTrade: true,
    expectedAccount: userPk,
    expectedPayer: preview?.activePubkey ?? undefined,
    txsBase64: [encodeBase64(compiled.wireBytes)],
  });
  void inBps;
  if (reply.ok) return { ok: true, result: reply.result };
  return { ok: false, error: reply.error || "Rejected" };
}

async function handlePopupMessage(msg: PopupMessage): Promise<unknown> {
  // Page lookups and consent changes never need to restore a wallet session.
  if (msg.type === "swig:setCaLinks") {
    const enabled = msg.enabled === true && await hasCaLinksPermission();
    await extApi.storage.local.set({ [CA_LINKS_STORAGE_KEY]: enabled });
    if (!enabled) cancelCaLookups();
    return { caLinksEnabled: await loadCaLinksEnabled() };
  }
  if (msg.type === "swig:checkMints" || msg.type === "swig:tokenIntel" ||
      msg.type === "swig:quickQuote" || msg.type === "swig:quickTrade") {
    if (!await loadCaLinksEnabled()) return { ok: false, error: "Page lookups are off" };
    if (msg.type === "swig:checkMints") return handleCheckMints(msg.addresses);
    if (msg.type === "swig:tokenIntel") return fetchTokenIntel(msg.mint, msg.symbol);
    if (msg.type === "swig:quickQuote") return fetchQuickQuote(msg.outputMint, msg.amountLamports);
  }
  await ensureSessionRestored();
  switch (msg.type) {
    case "swig:getState":
      return getBackgroundState();
    case "swig:unlock":
      await vault.unlock(msg.password);
      await persistSessionUnlock(msg.password);
      await resetAutoLock();
      return getBackgroundState();
    case "swig:lock":
      vault.lock();
      await clearSessionUnlock();
      if (autoLockTimer) clearTimeout(autoLockTimer);
      return getBackgroundState();
    case "swig:setSignerMode":
      await extApi.storage.local.set({
        [SIGNER_MODE_KEY]: {
          mode: msg.mode,
          swigAddress: msg.swigAddress ?? null,
          swigWalletAddress: msg.swigWalletAddress ?? null,
          roleId: typeof msg.roleId === "number" ? msg.roleId : 0,
        } satisfies SignerModeState,
      });
      return getBackgroundState();
    case "swig:vaultUpdated":
      // Vault modified by popup UI — clear stale memory if locked
      if (vault.isUnlocked) vault.lock();
      return getBackgroundState();
    case "swig:reloadVault": {
      if (vault.isUnlocked) vault.lock();
      await ensureSessionRestored();
      return getBackgroundState();
    }
    case "swig:setAutoLock": {
      const cfg = await loadWalletConfig(vaultStorage);
      cfg.autoLockMinutes = Math.max(1, Math.min(120, Math.floor(msg.minutes)));
      autoLockMinutes = cfg.autoLockMinutes;
      await saveWalletConfig(cfg, vaultStorage);
      await resetAutoLock();
      return getBackgroundState();
    }
    case "swig:getApproval": {
      const entry = pendingApprovals.get(msg.id);
      return entry ? { ok: true, approval: entry.approval } : { ok: false, approval: null };
    }
    case "swig:setAutoApprove": {
      const cfg = await loadWalletConfig(vaultStorage);
      if (msg.global) {
        cfg.autoApproveGlobal = Boolean(msg.enabled);
      } else if (msg.origin) {
        if (msg.enabled) {
          cfg.autoApproveOrigins[msg.origin] = {
            enabled: true,
            maxLamportsPerTx: msg.maxLamportsPerTx ?? DEFAULT_AUTO_APPROVE_MAX_LAMPORTS,
            enabledAt: Date.now(),
          };
        } else {
          delete cfg.autoApproveOrigins[msg.origin];
        }
      }
      await saveWalletConfig(cfg, vaultStorage);
      return getBackgroundState();
    }
    case "swig:quickTrade":
      return handleQuickTrade(msg.outputMint, msg.amountLamports, msg.inBps);
    case "swig:clearAutoApprove": {
      const cfg = await loadWalletConfig(vaultStorage);
      if (msg.origin) {
        delete cfg.autoApproveOrigins[msg.origin];
      } else {
        cfg.autoApproveGlobal = false;
        cfg.autoApproveOrigins = {};
      }
      await saveWalletConfig(cfg, vaultStorage);
      return getBackgroundState();
    }
    case "swig:resolveApproval": {
      const entry = pendingApprovals.get(msg.id);
      if (!entry) {
        return {
          ok: false,
          error: resolvedApprovalIds.has(msg.id)
            ? "Already resolved — close this window"
            : "Request expired — close this window and retry on the dApp",
        };
      }
      if (entry.inFlight) {
        return { ok: false, error: "Already signing — please wait…" };
      }
      if (entry.approval.kind === "connect" && !withinBridgeTimeout(entry.approval.createdAt, Date.now())) {
        pendingApprovals.delete(msg.id);
        markApprovalResolved(msg.id);
        const error = "Connection request expired. Retry on the site.";
        entry.resolve(makeReply(msg.id, false, undefined, error));
        return { ok: false, error };
      }
      if (!msg.approved) {
        pendingApprovals.delete(msg.id);
        markApprovalResolved(msg.id);
        entry.resolve(makeReply(msg.id, false, undefined, msg.error || "Rejected by user"));
        return { ok: true };
      }
      // Keep approval pending if vault is locked so popup can unlock & retry in place!
      if (!vault.isUnlocked) {
        return {
          ok: false,
          locked: true,
          error: "Vault is locked — enter password below to unlock & approve",
        };
      }
      // Guard against concurrent double-submit/replay while async signing runs.
      entry.inFlight = true;
      try {
        if (entry.approval.expectedAccount) await verifySelection(entry.approval);
        if (msg.enableAutoApprove && !JUP_ORIGINS.includes(entry.approval.origin) && !entry.approval.returnForCosign && !msg.feePayerPubkey && entry.approval.origin) {
          const cfg = await loadWalletConfig(vaultStorage);
          cfg.autoApproveOrigins[entry.approval.origin] = {
            enabled: true,
            maxLamportsPerTx: msg.autoApproveMaxLamports ?? DEFAULT_AUTO_APPROVE_MAX_LAMPORTS,
            enabledAt: Date.now(),
          };
          await saveWalletConfig(cfg, vaultStorage);
        }
        if(entry.replacement && Date.now()>=entry.replacement.preview.expiresAt) entry.replacement=undefined;
        if(entry.replacement && !msg.replacementId) throw new RetryableApprovalError("Explicit review of the new Jupiter quote is required.");
        const result = msg.replacementId ? await approveReplacement(entry,msg.replacementId) : await executeApprovedAction(entry.approval, {
          enabled: msg.autoSave ?? true,
          inBps: typeof msg.autoSaveInBps === "number" ? msg.autoSaveInBps : 45,
        }, msg.feePayerPubkey);
        pendingApprovals.delete(msg.id);
        markApprovalResolved(msg.id);
        const rObj = result as { directBroadcast?: boolean; signature?: string; solscanUrl?: string } | null;
        if (rObj?.directBroadcast && rObj.signature) {
          recentDirectBroadcasts.set(entry.approval.origin, { ts: Date.now(), sig: rObj.signature });
          // Use Wallet Standard rejection phrasing so dApps (jup.ag Ultra) stop retrying immediately!
          entry.resolve(
            makeReply(
              msg.id,
              false,
              undefined,
              `User rejected the request. (${(result as any)?.replacement?"Replacement AMM swap":"Swig signV2"} already confirmed on-chain: ${rObj.solscanUrl ?? `https://solscan.io/tx/${rObj.signature}`})`,
            ),
          );
          return { ok: true, result };
        }
        entry.resolve(makeReply(msg.id, true, result));
        return { ok: true, result };
      } catch (e) {
        const errMsg = e instanceof Error ? e.message : "Action failed";
        if(e instanceof JupiterReplacementRequired) {
          try { const replacement=await prepareReplacement(entry,e,msg);entry.inFlight=false;return {ok:true,replacement}; }
          catch(prep) {entry.inFlight=false;return {ok:false,error:prep instanceof Error?prep.message:String(prep)};}
        }
        if (e instanceof RetryableApprovalError) {
          if(msg.replacementId) entry.replacement=undefined;
          // Pre-sign sim/guard failure — keep request alive so user can switch signer / retry / reject!
          entry.inFlight = false;
          return { ok: false, error: errMsg };
        }
        pendingApprovals.delete(msg.id);
        markApprovalResolved(msg.id);
        entry.resolve(makeReply(msg.id, false, undefined, errMsg));
        return { ok: false, error: errMsg };
      }
    }
    case "swig:signAndSendWire": {
      if (!vault.isUnlocked) {
        return { ok: false, locked: true, error: "Vault is locked — unlock before signing" };
      }
      const cfg = await loadWalletConfig(vaultStorage);
      const kp = vault.getActiveKeypair();
      const signed = await signWireTransaction(decodeBase64(msg.wireBase64), kp);
      const sent = await sendAndConfirmWire(signed, cfg.rpcUrl);
      await resetAutoLock();
      return { ok: true, signature: sent.signature, slot: sent.slot };
    }
    default:
      throw new Error("Unknown popup message");
  }
}

// Reject closing a popup silently without resolving pending requests
extApi.windows?.onRemoved?.addListener((windowId: number) => {
  for (const [id, entry] of pendingApprovals.entries()) {
    if (entry.windowId === windowId) {
      pendingApprovals.delete(id);
      markApprovalResolved(id);
      entry.resolve(makeReply(id, false, undefined, "Approval window closed"));
    }
  }
});

extApi.runtime.onMessage.addListener((message: unknown, sender: chrome.runtime.MessageSender, sendResponse: (r: unknown) => void) => {
  const m = message as ({ type?: "swig:bridge"; origin?: string; request?: BridgeRequest } | PopupMessage);
  if (m && "type" in m && m.type === "swig:bridge" && "request" in m && m.request) {
    // Prefer browser-verified sender.origin / sender.url origin over untrusted payload string!
    let verifiedOrigin = "";
    if (sender?.origin) verifiedOrigin = sender.origin;
    else if (sender?.url) {
      try {
        verifiedOrigin = new URL(sender.url).origin;
      } catch {
        verifiedOrigin = "";
      }
    }
    if (!verifiedOrigin || (m.origin && m.origin !== verifiedOrigin)) {
      sendResponse(makeReply(m.request.id, false, undefined, "Origin spoof detected and rejected"));
      return true;
    }
    const request = m.request;
    void handleBridgeRequest(verifiedOrigin, request).then(sendResponse, (err) =>
      sendResponse(makeReply(request.id, false, undefined, err instanceof Error ? err.message : RECONNECT)),
    );
    return true;
  }

  // Only allow extension popup / internal pages to invoke swig:* control messages!
  if (sender?.id && sender.id !== extApi.runtime.id) {
    sendResponse({ ok: false, error: "Unauthorized sender" });
    return true;
  }

  if (typeof m?.type === "string" && m.type.startsWith("swig:") && m.type !== "swig:bridge") {
    const popupOnly = m.type === "swig:setCaLinks" || m.type === "swig:getState" ||
      m.type === "swig:resolveApproval" || m.type === "swig:getApproval" || m.type === "swig:unlock";
    if (popupOnly && !sender.url?.startsWith(extApi.runtime.getURL(""))) {
      sendResponse({ ok: false, error: "This wallet action is available only in Savings Wallet" });
      return true;
    }
    void handlePopupMessage(m as PopupMessage)
      .then((res) => sendResponse(res))
      .catch((e) => sendResponse({ ok: false, error: e instanceof Error ? e.message : String(e) }));
    return true;
  }
  return false;
});
