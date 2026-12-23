export const SWIG_PROGRAM_ID = "swigypWHEksbC64pWKwah1WTeh9JXwx8H1rJHLdbQMB";
export const SQUADS_SMART_ACCOUNT_PROGRAM_ID = "SMRTzfY6DfH5ik3TKiyLFfXexV8uSG3d2UksSCYdunG";
export const LP_ZAP_PROGRAM_ID = "ETZVHjJsKTN6xdByfuEmaNmxmYDzpp8LmiTzpNqX4AnQ";
export const ORCA_WHIRLPOOL_PROGRAM_ID = "whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc";
export const ORCA_FEE_AUTHORITY_12NQ = "12Nqk2jyA3XNe3rPxAaLFixytmohnMrBfCsdwrCfWNm2";
export const JUPITER_V6_PROGRAM_ID = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
export const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM_ID = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
export const SYSTEM_PROGRAM_ID = "11111111111111111111111111111111";
export const HOLOSOL_TREASURY = "EimgziyPcdpPeQArPdAf1FBLh8G4Mtw8payWdEaXn7cv";
export const DEFAULT_RPC_URL = "https://jup.lping.fun/api/rpc";
export const FALLBACK_RPC_URL = "https://api.mainnet.solana.com";
export const JUP_PRICE_API = "https://lite-api.jup.ag/price/v3";

export const WSOL_MINT = "So11111111111111111111111111111111111111112";
export const TOROSOL_MINT = "Gmd2K22WVRjhMH7eFfAWNa2y782zKSgHcgd8Gd457Mzt";

export const ECOSYSTEM_LINKS = [
  { id: "jup", label: "JUP", href: "https://jup.lping.fun" },
  { id: "vault", label: "VAULT", href: "https://vault.lping.fun" },
  { id: "arena", label: "ARENA", href: "https://arena.lping.fun" },
  { id: "wallet", label: "WALLET", href: "https://wallet.lping.fun" },
  { id: "lping", label: "LPING", href: "https://lping.fun" },
] as const;

export interface KnownToken {
  symbol: string;
  name: string;
  mint: string;
  decimals: number;
  program: "spl" | "t22";
  highlight?: "torosol";
}

export const KNOWN_TOKENS: Record<string, KnownToken> = {
  [WSOL_MINT]: {
    symbol: "SOL",
    name: "Wrapped SOL",
    mint: WSOL_MINT,
    decimals: 9,
    program: "spl",
  },
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: {
    symbol: "USDC",
    name: "USD Coin",
    mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    decimals: 6,
    program: "spl",
  },
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: {
    symbol: "USDT",
    name: "Tether USD",
    mint: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
    decimals: 6,
    program: "spl",
  },
  [TOROSOL_MINT]: {
    symbol: "toroSOL",
    name: "toroSOL",
    mint: TOROSOL_MINT,
    decimals: 9,
    program: "t22",
    highlight: "torosol",
  },
  JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN: {
    symbol: "JUP",
    name: "Jupiter",
    mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
    decimals: 6,
    program: "spl",
  },
  DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263: {
    symbol: "BONK",
    name: "Bonk",
    mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
    decimals: 5,
    program: "spl",
  },
  EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm: {
    symbol: "WIF",
    name: "dogwifhat",
    mint: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm",
    decimals: 6,
    program: "spl",
  },
  "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R": {
    symbol: "RAY",
    name: "Raydium",
    mint: "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R",
    decimals: 6,
    program: "spl",
  },
  orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE: {
    symbol: "ORCA",
    name: "Orca",
    mint: "orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE",
    decimals: 6,
    program: "spl",
  },
};

export const PROGRAM_LABELS: Record<string, string> = {
  [SWIG_PROGRAM_ID]: "Swig",
  [SQUADS_SMART_ACCOUNT_PROGRAM_ID]: "Squads",
  [LP_ZAP_PROGRAM_ID]: "lp-zap",
  "62sN5ruWpmEssLxmfwgvEPpsE9oAcUAhJgtWeDdNahHP": "toroSOL",
  SP12tWFxD9oJsVWNavTTBZvMbA6gkAmxtVgxdqvyvhY: "Sanctum Stake",
  HKiSnPXaozmjKS3LavS4ic6w5JghC15gQKX7RYAwC24V: "Doublemint · coming back again soon",
  [ORCA_WHIRLPOOL_PROGRAM_ID]: "Orca Whirlpool",
  [JUPITER_V6_PROGRAM_ID]: "Jupiter v6",
  [TOKEN_PROGRAM_ID]: "SPL Token",
  [TOKEN_2022_PROGRAM_ID]: "Token-2022",
  [SYSTEM_PROGRAM_ID]: "System",
  [HOLOSOL_TREASURY]: "Holosol RPC",
  ComputeBudget111111111111111111111111111111: "Compute Budget",
  ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL: "ATA Program",
  metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s: "Metaplex",
};

export function shortAddr(addr: string, head = 4, tail = 4): string {
  if (!addr || addr.length <= head + tail + 2) return addr;
  return `${addr.slice(0, head)}…${addr.slice(-tail)}`;
}

export function solscanAccount(addr: string): string {
  return `https://solscan.io/account/${addr}`;
}

export function solscanTx(sig: string): string {
  return `https://solscan.io/tx/${sig}`;
}

export function fmtUsd(value: number): string {
  if (!Number.isFinite(value)) return "$0.00";
  if (value === 0) return "$0.00";
  if (Math.abs(value) < 0.01) return `$${value.toFixed(4)}`;
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: Math.abs(value) >= 1000 ? 0 : 2,
  }).format(value);
}

export function fmtSol(value: number, maxDecimals = 4): string {
  if (!Number.isFinite(value)) return "0";
  if (value === 0) return "0";
  if (Math.abs(value) < 0.0001) return value.toFixed(6).replace(/0+$/, "").replace(/\.$/, "");
  return value.toFixed(maxDecimals).replace(/\.?0+$/, "");
}

export function fmtSigned(value: number, decimals = 4): string {
  const prefix = value > 0 ? "+" : value < 0 ? "" : "";
  const formatted = value.toFixed(decimals).replace(/\.?0+$/, "");
  return `${prefix}${formatted === "-0" ? "0" : formatted}`;
}

export function labelProgram(id: string): string {
  return PROGRAM_LABELS[id] ?? shortAddr(id, 4, 4);
}
