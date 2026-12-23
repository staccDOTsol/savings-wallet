// Universal Auto-Save planner for ANY Solana transaction in Swig Wallet.
// Decodes literal primary IN & OUT deltas from simulateTx (lamports + SPL/Token-2022),
// computes exact 0..=255 bps lock legs (default 45/45 bps, 90% user / 10% 331n rake forever),
// handles 2-sided (swap), IN-only (pay/burn), OUT-only (claim/harvest), and 0-delta (skip),
// and determines honest execution mode (append-v1 / followup-lock / unsupported-mint / none).
// NEVER silently mutates a transaction and NEVER fakes a lock receipt.

import { Keypair } from "@solana/web3.js";
import {
  LP_ZAP_PROGRAM_ID,
  RAKE_RECIPIENT_331N,
  SOL_MINT,
  TOROSOL_MINT,
  USDC_MINT,
  shortAddr,
} from "./codec.ts";
import { V1_MAX_ACCOUNTS, V1_MAX_TX_BYTES } from "./txv1.ts";
import type { DecodedTxSummary, SimulationResult } from "./tx-engine.ts";

export const DEFAULT_AUTO_SAVE_IN_BPS = 45;
export const DEFAULT_AUTO_SAVE_OUT_BPS = 45;
export const FLAGSHIP_WHIRLPOOL_WSOL_USDC = "DNxvuj9ceC5TpA5tr3KPnuS7byHCgif8uoZod1bMTeWz";
export const BASE_FEE_EXCLUSION_MIN_LAMPORTS = 5_000n;
export const BASE_FEE_EXCLUSION_MAX_LAMPORTS = 50_000n;
/** Conservative headroom needed to append a compact lp-zap lock onto an existing 0x81 tx */
export const APPEND_V1_EXTRA_BYTES_EST = 750;
export const APPEND_V1_EXTRA_ACCOUNTS_EST = 14;

export const SUPPORTED_AUTO_SAVE_MINTS: Readonly<Record<string, { symbol: string; decimals: number }>> = {
  [SOL_MINT]: { symbol: "SOL", decimals: 9 },
  [USDC_MINT]: { symbol: "USDC", decimals: 6 },
  [TOROSOL_MINT]: { symbol: "toroSOL", decimals: 9 },
};

export type AutoSaveMode =
  | "append-v1"
  | "followup-lock"
  | "unsupported-mint"
  | "disabled"
  | "none";

export interface AutoSaveLegPlan {
  side: "in" | "out";
  mint: string;
  symbol: string;
  decimals: number;
  deltaAtomic: string;
  absAtomic: string;
  bps: number;
  totalLockAtomic: string;
  userSaveAtomic: string;
  rake331nAtomic: string;
  supportedMint: boolean;
}

export interface AutoSavePlan {
  enabled: boolean;
  /** Bitmask matching lp-zap convention: 0=none, 9=IN-only, 10=OUT-only, 11=both */
  legsMask: 0 | 9 | 10 | 11;
  inLeg: AutoSaveLegPlan | null;
  outLeg: AutoSaveLegPlan | null;
  mode: AutoSaveMode;
  programId: string;
  rakeRecipient: string;
  flagshipWhirlpool: string;
  lockWireBase64?: string;
  simOk?: boolean;
  note: string;
}

function clampBps(bps: number): number {
  if (!Number.isFinite(bps)) return 0;
  return Math.max(0, Math.min(255, Math.round(bps)));
}

function mintMeta(mint: string): { symbol: string; decimals: number; supported: boolean } {
  const known = SUPPORTED_AUTO_SAVE_MINTS[mint];
  if (known) return { ...known, supported: true };
  return { symbol: shortAddr(mint, 4, 4), decimals: 6, supported: false };
}

function buildLeg(
  side: "in" | "out",
  mint: string,
  deltaSigned: bigint,
  bps: number,
  decimalsHint?: number,
): AutoSaveLegPlan {
  const abs = deltaSigned < 0n ? -deltaSigned : deltaSigned;
  const effBps = clampBps(bps);
  const meta = mintMeta(mint);
  const total = (abs * BigInt(effBps)) / 10_000n;
  const rake = (total * 10n) / 100n;
  const userSave = total - rake;
  return {
    side,
    mint,
    symbol: meta.symbol,
    decimals: decimalsHint ?? meta.decimals,
    deltaAtomic: deltaSigned.toString(),
    absAtomic: abs.toString(),
    bps: effBps,
    totalLockAtomic: total.toString(),
    userSaveAtomic: userSave.toString(),
    rake331nAtomic: rake.toString(),
    supportedMint: meta.supported,
  };
}

export interface BuildAutoSavePlanParams {
  summary?: DecodedTxSummary | null;
  sim: SimulationResult;
  user: string;
  inBps?: number;
  outBps?: number;
  enabled?: boolean;
}

/** Check atomic units before any UI conversion. Unknown precision is display-only. */
export function canSliceToken(delta: bigint, decimals?: number): boolean {
  return (delta < -1n || delta > 1n) && decimals !== undefined &&
    Number.isInteger(decimals) && decimals > 0 && decimals <= 255;
}

export function buildAutoSavePlan(params: BuildAutoSavePlanParams): AutoSavePlan {
  const inBps = clampBps(params.inBps ?? DEFAULT_AUTO_SAVE_IN_BPS);
  const outBps = clampBps(params.outBps ?? DEFAULT_AUTO_SAVE_OUT_BPS);
  const enabled = params.enabled ?? true;
  const user = params.user;

  const base = {
    programId: LP_ZAP_PROGRAM_ID,
    rakeRecipient: RAKE_RECIPIENT_331N,
    flagshipWhirlpool: FLAGSHIP_WHIRLPOOL_WSOL_USDC,
  };

  if (!enabled || (inBps === 0 && outBps === 0)) {
    return {
      ...base,
      enabled: false,
      legsMask: 0,
      inLeg: null,
      outLeg: null,
      mode: "disabled",
      note: "Auto-Save disabled (0% / 0%) — original transaction will sign unchanged.",
    };
  }

  // Collect literal user-scoped candidates (token deltas + native SOL lamport delta)
  type Candidate = { mint: string; delta: bigint; decimals?: number };
  const negCandidates: Candidate[] = [];
  const posCandidates: Candidate[] = [];

  for (const td of params.sim.tokenDeltas) {
    if (td.owner !== user) continue;
    const decimals = td.decimals ?? SUPPORTED_AUTO_SAVE_MINTS[td.mint]?.decimals;
    if (!canSliceToken(td.deltaAmount, decimals)) continue;
    const candidates = td.deltaAmount < 0n ? negCandidates : posCandidates;
    candidates.push({ mint: td.mint, delta: td.deltaAmount, decimals });
  }

  const payerRow = params.sim.lamportDeltas.find((d) => d.address === user);
  const solDelta = payerRow?.deltaLamports ?? (params.summary?.feePayer === user ? params.sim.payerDeltaLamports : null);

  if (solDelta !== null && solDelta !== 0n) {
    const absSol = solDelta < 0n ? -solDelta : solDelta;
    const isLikelyBaseFeeOnly =
      solDelta < 0n &&
      absSol >= BASE_FEE_EXCLUSION_MIN_LAMPORTS &&
      absSol <= BASE_FEE_EXCLUSION_MAX_LAMPORTS;
    const hasOtherDeltas = negCandidates.length > 0 || posCandidates.length > 0;
    const isPureZeroFee = solDelta < 0n && absSol <= BASE_FEE_EXCLUSION_MAX_LAMPORTS && !hasOtherDeltas;

    if (solDelta < 0n && !isLikelyBaseFeeOnly && !isPureZeroFee) {
      negCandidates.push({ mint: SOL_MINT, delta: solDelta });
    } else if (solDelta < 0n && isLikelyBaseFeeOnly && !hasOtherDeltas) {
      // Pure fee-only / memo / config transaction -> ignore completely
    } else if (solDelta > 0n) {
      posCandidates.push({ mint: SOL_MINT, delta: solDelta });
    }
  }

  // Pick largest magnitude IN and OUT deltas
  negCandidates.sort((a, b) => (a.delta < b.delta ? -1 : a.delta > b.delta ? 1 : 0)); // most negative first
  posCandidates.sort((a, b) => (b.delta > a.delta ? 1 : b.delta < a.delta ? -1 : 0)); // most positive first

  const rawIn = negCandidates[0] ?? null;
  const rawOut = posCandidates[0] ?? null;

  // Exclude dust where floor(abs * bps / 10000) === 0
  const inCand = rawIn && inBps > 0 ? buildLeg("in", rawIn.mint, rawIn.delta, inBps, rawIn.decimals) : null;
  const outCand = rawOut && outBps > 0 ? buildLeg("out", rawOut.mint, rawOut.delta, outBps, rawOut.decimals) : null;
  const inLeg = inCand && BigInt(inCand.totalLockAtomic) > 0n ? inCand : null;
  const outLeg = outCand && BigInt(outCand.totalLockAtomic) > 0n ? outCand : null;

  if (!inLeg && !outLeg) {
    return {
      ...base,
      enabled: true,
      legsMask: 0,
      inLeg: null,
      outLeg: null,
      mode: "none",
      note: "No token delta — skipping Auto-Save",
    };
  }

  const legsMask: 0 | 9 | 10 | 11 = inLeg && outLeg ? 11 : inLeg ? 9 : 10;
  const anySupported = Boolean(inLeg?.supportedMint || outLeg?.supportedMint);

  if (!anySupported) {
    return {
      ...base,
      enabled: true,
      legsMask,
      inLeg,
      outLeg,
      mode: "unsupported-mint",
      note: "No verified 12Nq Orca pool mapped for these mints — skipping Auto-Save.",
    };
  }

  const isV1 = params.summary?.version === 1;
  const byteOk = isV1 && (params.summary?.byteLength ?? V1_MAX_TX_BYTES) + APPEND_V1_EXTRA_BYTES_EST <= V1_MAX_TX_BYTES;
  const acctOk = isV1 && (params.summary?.accountCount ?? V1_MAX_ACCOUNTS) + APPEND_V1_EXTRA_ACCOUNTS_EST <= V1_MAX_ACCOUNTS;
  const mode: AutoSaveMode = byteOk && acctOk ? "append-v1" : "followup-lock";

  const legDesc =
    legsMask === 11
      ? `${inLeg!.bps / 100}% IN + ${outLeg!.bps / 100}% OUT`
      : legsMask === 9
        ? `${inLeg!.bps / 100}% IN-only`
        : `${outLeg!.bps / 100}% OUT-only`;

  const note =
    mode === "append-v1"
      ? `Disclosed 0x81 append eligible (${legDesc}, 90% you / 10% 331n forever via ETZVHjJs).`
      : `Separate follow-up ETZVHjJs lock tx recommended (${legDesc}, preserves original tx byte/CPI limit).`;

  return {
    ...base,
    enabled: true,
    legsMask,
    inLeg,
    outLeg,
    mode,
    note,
  };
}

/**
 * Optionally build a real follow-up lock tx via live jup.lping.fun /api/build-tx
 * (only when the user explicitly toggles Auto-Save ON for a supported leg pair).
 */
export async function buildAutoSaveFollowupWire(
  plan: AutoSavePlan,
  user: string,
  apiBase = "https://jup.lping.fun",
): Promise<AutoSavePlan> {
  if (plan.mode !== "append-v1" && plan.mode !== "followup-lock") return plan;
  const primaryIn = plan.inLeg?.supportedMint ? plan.inLeg : null;
  const primaryOut = plan.outLeg?.supportedMint ? plan.outLeg : null;
  const inMint = primaryIn?.mint ?? (primaryOut?.mint === SOL_MINT ? USDC_MINT : SOL_MINT);
  const outMint = primaryOut?.mint ?? (inMint === SOL_MINT ? USDC_MINT : SOL_MINT);
  const amount = primaryIn?.absAtomic ?? primaryOut?.absAtomic ?? "0";
  if (amount === "0") return plan;

  const res = await fetch(`${apiBase.replace(/\/+$/, "")}/api/build-tx`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      user,
      inputMint: inMint,
      outputMint: outMint,
      amount,
      inBps: primaryIn ? primaryIn.bps : 0,
      outBps: primaryOut ? primaryOut.bps : 0,
      slippageBps: 50,
      tierId: "adaptive-12y-1032",
      txFormat: "v1",
      ephemeral: {
        vaultA: Keypair.generate().publicKey.toBase58(),
        vaultB: Keypair.generate().publicKey.toBase58(),
        inUserPosMint: Keypair.generate().publicKey.toBase58(),
        inRakePosMint: Keypair.generate().publicKey.toBase58(),
        outUserPosMint: Keypair.generate().publicKey.toBase58(),
        outRakePosMint: Keypair.generate().publicKey.toBase58(),
      },
    }),
  });
  const built = (await res.json()) as {
    ok?: boolean;
    v1WireBase64?: string;
    wireBase64?: string;
    simulation?: { ok?: boolean };
  };
  if (!res.ok || !built.ok) return plan;
  return {
    ...plan,
    lockWireBase64: built.v1WireBase64 ?? built.wireBase64,
    simOk: built.simulation?.ok,
  };
}
