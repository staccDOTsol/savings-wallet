import {
  DEFAULT_RPC_URL,
  FALLBACK_RPC_URL,
  JUP_PRICE_API,
  KNOWN_TOKENS,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  TOROSOL_MINT,
  WSOL_MINT,
  shortAddr,
} from "../constants.ts";
import type { TokenBalanceRow, WalletPortfolio } from "../types.ts";

interface RpcParsedTokenAccount {
  pubkey: string;
  account: {
    data: {
      parsed: {
        info: {
          mint: string;
          state?: string;
          tokenAmount: {
            amount: string;
            decimals: number;
            uiAmount: number | null;
          };
        };
      };
    };
  };
}

async function rpcCall<T>(rpcUrl: string, method: string, params: unknown[]): Promise<T> {
  const candidates = rpcUrl === FALLBACK_RPC_URL ? [rpcUrl] : [rpcUrl, FALLBACK_RPC_URL];
  let lastErr: unknown = null;
  for (const url of candidates) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as { result?: T; error?: { message?: string } };
      if (json.error) throw new Error(json.error.message ?? `RPC error in ${method}`);
      return json.result as T;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(`RPC ${method} failed`);
}

async function fetchJupPrices(mints: string[]): Promise<Record<string, number>> {
  if (mints.length === 0) return {};
  const unique = Array.from(new Set(mints)).slice(0, 50);
  try {
    const res = await fetch(`${JUP_PRICE_API}?ids=${encodeURIComponent(unique.join(","))}`, {
      headers: { accept: "application/json" },
    });
    if (!res.ok) return {};
    const json = (await res.json()) as Record<string, { usdPrice?: number; price?: string }>;
    const out: Record<string, number> = {};
    for (const [mint, info] of Object.entries(json)) {
      const price =
        typeof info?.usdPrice === "number"
          ? info.usdPrice
          : typeof info?.price === "string"
            ? Number(info.price)
            : NaN;
      if (Number.isFinite(price) && price > 0) {
        out[mint] = price;
      }
    }
    return out;
  } catch {
    return {};
  }
}

async function fetchTokenMeta(
  mints: string[],
): Promise<Record<string, { symbol?: string; name?: string; logoUrl?: string | null }>> {
  const unique = Array.from(new Set(mints)).slice(0, 50);
  if (unique.length === 0) return {};
  const isExt = typeof location !== "undefined" && /^(chrome|moz)-extension:/i.test(location.protocol);
  const base = isExt ? "https://wallet.lping.fun" : "";
  try {
    const res = await fetch(`${base}/api/token-meta?mints=${encodeURIComponent(unique.join(","))}`, {
      headers: { accept: "application/json" },
    });
    if (!res.ok) return {};
    const j = (await res.json()) as {
      meta?: Record<string, { symbol?: string; name?: string; logoUrl?: string | null }>;
    };
    return j?.meta && typeof j.meta === "object" ? j.meta : {};
  } catch {
    return {};
  }
}

export async function fetchWalletPortfolio(
  address: string,
  rpcUrl: string = DEFAULT_RPC_URL,
): Promise<WalletPortfolio> {
  const [balSettled, splSettled, t22Settled] = await Promise.allSettled([
    rpcCall<{ value: number }>(rpcUrl, "getBalance", [address, { commitment: "confirmed" }]),
    rpcCall<{ value: RpcParsedTokenAccount[] }>(rpcUrl, "getTokenAccountsByOwner", [
      address,
      { programId: TOKEN_PROGRAM_ID },
      { encoding: "jsonParsed", commitment: "confirmed" },
    ]),
    rpcCall<{ value: RpcParsedTokenAccount[] }>(rpcUrl, "getTokenAccountsByOwner", [
      address,
      { programId: TOKEN_2022_PROGRAM_ID },
      { encoding: "jsonParsed", commitment: "confirmed" },
    ]),
  ]);

  if (balSettled.status === "rejected" && splSettled.status === "rejected" && t22Settled.status === "rejected") {
    throw balSettled.reason instanceof Error ? balSettled.reason : new Error("RPC unavailable");
  }

  const solBalance = balSettled.status === "fulfilled" ? (balSettled.value?.value ?? 0) / 1e9 : 0;
  const tokenScanLimited = splSettled.status === "rejected" || t22Settled.status === "rejected";
  const tokens: TokenBalanceRow[] = [];
  const nfts: TokenBalanceRow[] = [];

  const allEntries: Array<{ acc: RpcParsedTokenAccount; program: "spl" | "t22" }> = [
    ...(splSettled.status === "fulfilled" ? splSettled.value?.value ?? [] : []).map((acc) => ({
      acc,
      program: "spl" as const,
    })),
    ...(t22Settled.status === "fulfilled" ? t22Settled.value?.value ?? [] : []).map((acc) => ({
      acc,
      program: "t22" as const,
    })),
  ];

  const mintsToPrice = [WSOL_MINT];

  for (const { acc, program } of allEntries) {
    const info = acc.account.data.parsed.info;
    const raw = info.tokenAmount.amount;
    if (!raw || raw === "0") continue;
    const decimals = info.tokenAmount.decimals;
    const amountUi = info.tokenAmount.uiAmount ?? Number(raw) / 10 ** decimals;
    const known = KNOWN_TOKENS[info.mint];
    const isNft = decimals === 0 && raw === "1";

    if (isNft) {
      // Token-2022 frozen or non-transferable NFTs owned directly by user (e.g. locked Orca position NFTs)
      const isOrcaPosition = program === "t22" && info.state === "frozen";
      nfts.push({
        mint: info.mint,
        symbol: known?.symbol ?? (isOrcaPosition ? "Orca Pos" : shortAddr(info.mint, 4, 3)),
        name: known?.name ?? (isOrcaPosition ? "Locked Orca Position" : "NFT"),
        decimals,
        amountUi,
        amountRaw: raw,
        usdValue: null,
        priceUsd: null,
        program,
        isNft: true,
        isOrcaPosition,
        highlight: isOrcaPosition ? "orca_locked" : undefined,
        tokenAccount: acc.pubkey,
      });
      continue;
    }

    mintsToPrice.push(info.mint);
    tokens.push({
      mint: info.mint,
      symbol: known?.symbol ?? shortAddr(info.mint, 4, 3),
      name: known?.name ?? (program === "t22" ? "Token-2022" : "SPL Token"),
      decimals,
      amountUi,
      amountRaw: raw,
      usdValue: null,
      priceUsd: null,
      program,
      isNft: false,
      highlight: info.mint === TOROSOL_MINT ? "torosol" : undefined,
      tokenAccount: acc.pubkey,
    });
  }

  const [prices, metaMap] = await Promise.all([
    fetchJupPrices(mintsToPrice),
    fetchTokenMeta(mintsToPrice),
  ]);
  const solPriceUsd = prices[WSOL_MINT] ?? null;
  const solUsd = solPriceUsd !== null ? solBalance * solPriceUsd : null;

  let totalUsd = solUsd ?? 0;
  let anyPrice = solUsd !== null;

  for (const tok of tokens) {
    const meta = metaMap[tok.mint];
    if (meta) {
      if (!KNOWN_TOKENS[tok.mint]) {
        if (meta.symbol) tok.symbol = meta.symbol;
        if (meta.name) tok.name = meta.name;
      }
      if (meta.logoUrl) tok.logoUrl = meta.logoUrl;
    }
    const p = prices[tok.mint] ?? null;
    tok.priceUsd = p;
    if (p !== null) {
      tok.usdValue = tok.amountUi * p;
      totalUsd += tok.usdValue;
      anyPrice = true;
    }
  }

  // Sort: toroSOL first, then by USD value desc, then balance desc
  tokens.sort((a, b) => {
    if (a.highlight === "torosol" && b.highlight !== "torosol") return -1;
    if (b.highlight === "torosol" && a.highlight !== "torosol") return 1;
    const av = a.usdValue ?? -1;
    const bv = b.usdValue ?? -1;
    if (av !== bv) return bv - av;
    return b.amountUi - a.amountUi;
  });

  // Sort locked Orca position NFTs first
  nfts.sort((a, b) => Number(Boolean(b.isOrcaPosition)) - Number(Boolean(a.isOrcaPosition)));

  return {
    address,
    solBalance,
    solLogoUrl: metaMap[WSOL_MINT]?.logoUrl ?? null,
    solPriceUsd,
    solUsd,
    totalUsd: anyPrice ? totalUsd : null,
    tokens,
    nfts,
    loading: false,
    error: tokenScanLimited ? "Token list limited by public RPC — set custom RPC in Modules." : null,
    asOf: Date.now(),
  };
}
