// Canonical least-privilege Swig on-chain role presets per portfolio app ID.
// ONLY verified mainnet program IDs & treasuries — zero fabricated addresses.
// Enforced by background.ts and popup approval UI so untrusted pages cannot
// escalate scopes via requestAppSession().

import {
  HOLOSOL_TREASURY,
  JUPITER_V6_PROGRAM_ID,
  LP_ZAP_PROGRAM_ID,
  ORCA_WHIRLPOOL_PROGRAM_ID,
} from "./codec.ts";
import { SLOTS_PER_24H } from "./swig.ts";

export const TOROSOL_PROGRAM_ID = "62sN5ruWpmEssLxmfwgvEPpsE9oAcUAhJgtWeDdNahHP";
export const TOROSOL_POOL_PROGRAM_ID = "Fwd8W2RJ3ptGutucK1aTUYfe8iXj37WtjQBzUx7awF9K";
export const SANCTUM_STAKE_POOL_PROGRAM_ID = "SP12tWFxD9oJsVWNavTTBZvMbA6gkAmxtVgxdqvyvhY";
export const HOLOSOL_PROGRAM_ID = "HKiSnPXaozmjKS3LavS4ic6w5JghC15gQKX7RYAwC24V";
export const STARSWAR_PROGRAM_ID = "Hbu4EByGc17GxHYyiazxDMvtL6VvKxV4aRsZW95uzfu7";
export const KASH_DASH_PROGRAM_ID = "7LHp1cBFPnEMvyLHbbQ9qsXtDby8JdTv1QFrYkcNDPeN";
export const NASH_PROG_34X = "34xEGh8xQdeovFrvP4owSYFsSFWRXyPbfeRe23qHWsbT";
export const NASH_PROG_8GY = "8gyrzcYivmXj4itFgTTbXbdnusVUQRQ6AyqhQvqo8XXQ";
export const NASH_PROG_9TH = "9ThRixp46TwtAhjxn2apyojMogQr3vvXUCBCsNrhFSgC";
export const NASH_PROG_4GM = "4GMGc9aorW8GAWhAY3GrskuEX5PWnxwka9XGvYvz8Fvj";

export type AppScopeKind = "defi_scoped" | "micropay_destination" | "read_micropay_preset";

export interface AppScopePreset {
  id: string;
  name: string;
  origin: string;
  category: "swap-lock" | "lst" | "rpc" | "trading" | "games" | "culture";
  kind: AppScopeKind;
  unavailablePrograms?: string[];
  programIds: string[];
  programLabels: string[];
  destinationAllowlist?: string[];
  solRecurringCapLamports: string;
  solRecurringCapUi: string;
  windowSlots: string;
  sessionDurationSlots: string;
  sessionDurationLabel: string;
  note: string;
  verifiedPrograms: boolean;
}

const SLOTS_7D = (SLOTS_PER_24H * 7n).toString();
const SLOTS_24H = SLOTS_PER_24H.toString();

export const APP_SCOPES: readonly AppScopePreset[] = [
  {
    id: "lping-jup",
    name: "LPING JUP",
    origin: "https://jup.lping.fun",
    category: "swap-lock",
    kind: "defi_scoped",
    programIds: [LP_ZAP_PROGRAM_ID, ORCA_WHIRLPOOL_PROGRAM_ID, JUPITER_V6_PROGRAM_ID],
    programLabels: ["lp-zap", "Orca Whirlpool", "Jupiter v6"],
    solRecurringCapLamports: "250000000",
    solRecurringCapUi: "0.25 SOL / 24h",
    windowSlots: SLOTS_24H,
    sessionDurationSlots: SLOTS_24H,
    sessionDurationLabel: "24h",
    note: "Swap & lock via ETZVHjJs + Orca Whirlpool + Jupiter v6 (TransactionV1 0x81 native).",
    verifiedPrograms: true,
  },
  {
    id: "lping-vault",
    name: "LPING Vault",
    origin: "https://vault.lping.fun",
    category: "swap-lock",
    kind: "defi_scoped",
    programIds: [LP_ZAP_PROGRAM_ID, ORCA_WHIRLPOOL_PROGRAM_ID, JUPITER_V6_PROGRAM_ID],
    programLabels: ["lp-zap", "Orca Whirlpool", "Jupiter v6"],
    solRecurringCapLamports: "250000000",
    solRecurringCapUi: "0.25 SOL / 24h",
    windowSlots: SLOTS_24H,
    sessionDurationSlots: SLOTS_24H,
    sessionDurationLabel: "24h",
    note: "Leaderboard & vault saver swaps scoped to lp-zap + Orca + Jupiter.",
    verifiedPrograms: true,
  },
  {
    id: "lping-arena",
    name: "LPING Arena",
    origin: "https://arena.lping.fun",
    category: "swap-lock",
    kind: "defi_scoped",
    programIds: [LP_ZAP_PROGRAM_ID, ORCA_WHIRLPOOL_PROGRAM_ID, JUPITER_V6_PROGRAM_ID],
    programLabels: ["lp-zap", "Orca Whirlpool", "Jupiter v6"],
    solRecurringCapLamports: "250000000",
    solRecurringCapUi: "0.25 SOL / 24h",
    windowSlots: SLOTS_24H,
    sessionDurationSlots: SLOTS_24H,
    sessionDurationLabel: "24h",
    note: "Terminal swap-and-lock scoped to lp-zap + Orca + Jupiter.",
    verifiedPrograms: true,
  },
  {
    id: "lping-gobbler",
    name: "LP Gobbler",
    origin: "https://lping.fun",
    category: "swap-lock",
    kind: "defi_scoped",
    programIds: [LP_ZAP_PROGRAM_ID, ORCA_WHIRLPOOL_PROGRAM_ID],
    programLabels: ["lp-zap", "Orca Whirlpool"],
    solRecurringCapLamports: "250000000",
    solRecurringCapUi: "0.25 SOL / 24h",
    windowSlots: SLOTS_24H,
    sessionDurationSlots: SLOTS_24H,
    sessionDurationLabel: "24h",
    note: "Self-signed LP lock flows on lping.fun scoped to lp-zap + Orca Whirlpool.",
    verifiedPrograms: true,
  },
  {
    id: "torosol",
    name: "toroSOL",
    origin: "https://torosol.fun",
    category: "lst",
    kind: "defi_scoped",
    programIds: [TOROSOL_PROGRAM_ID, TOROSOL_POOL_PROGRAM_ID, SANCTUM_STAKE_POOL_PROGRAM_ID, LP_ZAP_PROGRAM_ID],
    programLabels: ["toroSOL LaunchedLst", "toroSOL Fwd8W2RJ", "Sanctum Stake Pool", "lp-zap"],
    solRecurringCapLamports: "500000000",
    solRecurringCapUi: "0.5 SOL / 24h",
    windowSlots: SLOTS_24H,
    sessionDurationSlots: SLOTS_24H,
    sessionDurationLabel: "24h",
    note: "Verified mainnet LST programs (62sN5ruW, Fwd8W2RJ, SP12tWFx, ETZVHjJs).",
    verifiedPrograms: true,
  },
  {
    id: "starswar",
    name: "StarsWar",
    origin: "https://starswar.holosol.xyz",
    category: "games",
    kind: "defi_scoped",
    programIds: [STARSWAR_PROGRAM_ID],
    programLabels: ["StarsWar (Hbu4EByG)"],
    solRecurringCapLamports: "250000000",
    solRecurringCapUi: "0.25 SOL / 24h",
    windowSlots: SLOTS_24H,
    sessionDurationSlots: SLOTS_24H,
    sessionDurationLabel: "24h",
    note: "Verified executable mainnet program Hbu4EByG + toroSOL T22 integration.",
    verifiedPrograms: true,
  },
  {
    id: "combos",
    name: "Holosol Combos",
    origin: "https://combos.holosol.xyz",
    category: "swap-lock",
    kind: "defi_scoped",
    programIds: [
      LP_ZAP_PROGRAM_ID,
      TOROSOL_PROGRAM_ID,
      TOROSOL_POOL_PROGRAM_ID,
      ORCA_WHIRLPOOL_PROGRAM_ID,
      SANCTUM_STAKE_POOL_PROGRAM_ID,
    ],
    unavailablePrograms: ["Blender Binary"],
    programLabels: ["lp-zap", "toroSOL", "Fwd8W2RJ", "Orca Whirlpool", "Sanctum Stake Pool"],
    solRecurringCapLamports: "250000000",
    solRecurringCapUi: "0.25 SOL / 24h",
    windowSlots: SLOTS_24H,
    sessionDurationSlots: SLOTS_24H,
    sessionDurationLabel: "24h",
    note: "Multi-leg verified Solana combos scoped strictly to live mainnet programs.",
    verifiedPrograms: true,
  },
  {
    id: "pulse",
    name: "Holosol Pulse",
    origin: "https://pulse.holosol.xyz",
    category: "swap-lock",
    kind: "defi_scoped",
    programIds: [TOROSOL_PROGRAM_ID, TOROSOL_POOL_PROGRAM_ID],
    unavailablePrograms: ["Escrow", "Doublemint"],
    programLabels: ["toroSOL", "Fwd8W2RJ"],
    solRecurringCapLamports: "100000000",
    solRecurringCapUi: "0.1 SOL / 24h",
    windowSlots: SLOTS_24H,
    sessionDurationSlots: SLOTS_24H,
    sessionDurationLabel: "24h",
    note: "Verified Pulse mainnet programs (62sN5ruW, Fwd8W2RJ).",
    verifiedPrograms: true,
  },
  {
    id: "kash-dash",
    name: "Kash Dash",
    origin: "https://kash-dash.jarettrsdunn.workers.dev",
    category: "games",
    kind: "defi_scoped",
    programIds: [KASH_DASH_PROGRAM_ID],
    programLabels: ["Kash Dash (7LHp1cBF)"],
    solRecurringCapLamports: "100000000",
    solRecurringCapUi: "0.1 SOL / 24h",
    windowSlots: SLOTS_24H,
    sessionDurationSlots: SLOTS_24H,
    sessionDurationLabel: "24h",
    note: "Verified executable mainnet program 7LHp1cBF.",
    verifiedPrograms: true,
  },
  {
    id: "live-nash",
    name: "live.nash.trading",
    origin: "https://live.nash.trading",
    category: "trading",
    kind: "defi_scoped",
    programIds: [NASH_PROG_8GY, TOROSOL_PROGRAM_ID],
    unavailablePrograms: ["Venue", "Binary", "Escrow"],
    programLabels: ["8gyrzcYi", "toroSOL"],
    solRecurringCapLamports: "250000000",
    solRecurringCapUi: "0.25 SOL / 24h",
    windowSlots: SLOTS_24H,
    sessionDurationSlots: SLOTS_24H,
    sessionDurationLabel: "24h",
    note: "Verified live.nash.trading mainnet programs (8gyrzcYi, 62sN5ruW).",
    verifiedPrograms: true,
  },
  {
    id: "holosol",
    name: "Holosol RPC",
    origin: "https://holosol.xyz",
    category: "rpc",
    kind: "micropay_destination",
    programIds: [],
    programLabels: [],
    unavailablePrograms: ["Doublemint"],
    destinationAllowlist: [HOLOSOL_TREASURY],
    solRecurringCapLamports: "50000000",
    solRecurringCapUi: "0.05 SOL / 24h",
    windowSlots: SLOTS_24H,
    sessionDurationSlots: SLOTS_7D,
    sessionDurationLabel: "7d",
    note: "Destination-scoped x402 RPC credit top-ups strictly to Holosol Treasury (EimgziyP…).",
    verifiedPrograms: false,
  },
  {
    id: "stacc-trade",
    name: "stacc.trade",
    origin: "https://stacc.trade",
    category: "trading",
    kind: "read_micropay_preset",
    programIds: [],
    programLabels: [],
    solRecurringCapLamports: "50000000",
    solRecurringCapUi: "0.05 SOL / 24h",
    windowSlots: SLOTS_24H,
    sessionDurationSlots: SLOTS_24H,
    sessionDurationLabel: "24h",
    note: "read/x402 preset — add venue program IDs before trading",
    verifiedPrograms: false,
  },
  {
    id: "nash-trading",
    name: "nash.trading",
    origin: "https://nash.trading",
    category: "trading",
    kind: "read_micropay_preset",
    programIds: [],
    programLabels: [],
    solRecurringCapLamports: "50000000",
    solRecurringCapUi: "0.05 SOL / 24h",
    windowSlots: SLOTS_24H,
    sessionDurationSlots: SLOTS_24H,
    sessionDurationLabel: "24h",
    note: "read/x402 preset — add venue program IDs before trading",
    verifiedPrograms: false,
  },
  {
    id: "surebets",
    name: "surebets.fun",
    origin: "https://surebets.fun",
    category: "trading",
    kind: "read_micropay_preset",
    programIds: [],
    programLabels: [],
    solRecurringCapLamports: "50000000",
    solRecurringCapUi: "0.05 SOL / 24h",
    windowSlots: SLOTS_24H,
    sessionDurationSlots: SLOTS_24H,
    sessionDurationLabel: "24h",
    note: "read/x402 preset — add venue program IDs before trading",
    verifiedPrograms: false,
  },
  {
    id: "noflowers",
    name: "noflowers.fyi",
    origin: "https://noflowers.fyi",
    category: "culture",
    kind: "read_micropay_preset",
    programIds: [],
    programLabels: [],
    solRecurringCapLamports: "50000000",
    solRecurringCapUi: "0.05 SOL / 24h",
    windowSlots: SLOTS_24H,
    sessionDurationSlots: SLOTS_24H,
    sessionDurationLabel: "24h",
    note: "read/x402 preset — add venue program IDs before trading",
    verifiedPrograms: false,
  },
  {
    id: "gameception",
    name: "gameception.games",
    origin: "https://gameception.games",
    category: "games",
    kind: "read_micropay_preset",
    programIds: [],
    programLabels: [],
    solRecurringCapLamports: "50000000",
    solRecurringCapUi: "0.05 SOL / 24h",
    windowSlots: SLOTS_24H,
    sessionDurationSlots: SLOTS_24H,
    sessionDurationLabel: "24h",
    note: "read/x402 preset — add venue program IDs before trading",
    verifiedPrograms: false,
  },
  {
    id: "wakinggames",
    name: "wakinggames.games",
    origin: "https://wakinggames.games",
    category: "games",
    kind: "read_micropay_preset",
    programIds: [],
    programLabels: [],
    solRecurringCapLamports: "50000000",
    solRecurringCapUi: "0.05 SOL / 24h",
    windowSlots: SLOTS_24H,
    sessionDurationSlots: SLOTS_24H,
    sessionDurationLabel: "24h",
    note: "read/x402 preset — add venue program IDs before trading",
    verifiedPrograms: false,
  },
];

export function getAppScope(appId: string): AppScopePreset | null {
  return APP_SCOPES.find((s) => s.id === appId) ?? null;
}

export function getAppScopeByOrigin(origin: string): AppScopePreset | null {
  const norm = origin.replace(/\/+$/, "").toLowerCase();
  return APP_SCOPES.find((s) => s.origin.toLowerCase() === norm) ?? null;
}

export function validateAppSessionRequest(
  appId: string,
  requestOrigin: string,
): { ok: true; scope: AppScopePreset; originWarning: string | null } | { ok: false; error: string } {
  const scope = getAppScope(appId);
  if (!scope) {
    return {
      ok: false,
      error: `Unknown appId "${appId}". Scoped sessions are restricted to verified presets in app-scopes.ts (no arbitrary program escalation).`,
    };
  }
  if (scope.unavailablePrograms?.length && !scope.programIds.length) return { ok: false, error: "coming back again soon" };
  const cleanOrigin = requestOrigin.replace(/\/+$/, "").toLowerCase();
  const isLocal = cleanOrigin.startsWith("http://localhost") || cleanOrigin.startsWith("http://127.0.0.1");
  const originMatches = cleanOrigin === scope.origin.toLowerCase() || isLocal;
  const originWarning = originMatches
    ? null
    : `Origin mismatch: ${requestOrigin} requested scope for ${scope.origin}. Verify carefully before approving!`;
  return { ok: true, scope, originWarning };
}
