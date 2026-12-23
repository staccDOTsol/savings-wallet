interface LockRow {
  wallet: string;
  house?: boolean;
  verifiedDeposits?: boolean;
  inMint: string;
  outMint: string;
  inLockAtomic: string;
  outLockAtomic: string;
  usdLocked: number;
}

export interface CounterState {
  ok: boolean;
  prices?: Record<string, number>;
  pricesAsOf?: number | null;
  stale?: boolean;
  tokens?: {mint: string; decimals: number}[];
  hub: {
    available?: boolean;
    totalLockedUsd: number;
    totalLocks: number;
    uniqueSavers: number;
    recentLocks: LockRow[];
    leaderboard: {wallet: string; usdLocked: number; lockCount: number; house?: boolean}[];
    uptake?: {houseLocks: number; houseWallets: number; otherLocks: number; otherWallets: number};
  };
}

export function freshPrices(state: CounterState, now: number) {
  const asOf = state.pricesAsOf;
  return state.stale === false && typeof asOf === "number" && asOf <= now && now - asOf <= 60_000
    ? state.prices : undefined;
}

// The hub's 30-receipt window and 50-wallet leaderboard are not a full ledger.
// Mark the recorded deposit basket only when its complete history is priced.
// This is neither the current LP composition nor a withdrawable wallet balance.
export function counters(state: CounterState, wallet: string | null, now: number, rakeFeesUsd: number | null) {
  const hub = state.hub;
  if (!state.ok || !hub?.available || !Array.isArray(hub.recentLocks) || !Array.isArray(hub.leaderboard) ||
      !Number.isSafeInteger(hub.totalLocks) || hub.totalLocks < 0 || !Number.isSafeInteger(hub.uniqueSavers) ||
      hub.uniqueSavers < 0 || hub.uniqueSavers > hub.totalLocks || hub.recentLocks.length > hub.totalLocks) {
    throw new Error("Lock feed unavailable");
  }
  const rows = hub.recentLocks.filter(r => !wallet || r.wallet === wallet);
  const rank = wallet ? hub.leaderboard.find(row => row.wallet === wallet) : undefined;
  const complete = hub.recentLocks.length === hub.totalLocks;
  const missing = wallet && !rank && !complete && (rows.length > 0 || hub.leaderboard.length < hub.uniqueSavers);
  const count = wallet ? rank?.lockCount ?? (missing ? null : rows.length) : hub.totalLocks;
  const cost = wallet ? rank?.usdLocked ?? rows.reduce((sum, r) => sum + r.usdLocked, 0) : hub.totalLockedUsd;
  if (count !== null && (!Number.isSafeInteger(count) || count < rows.length || count > hub.totalLocks)) {
    throw new Error("Inconsistent lock feed");
  }
  const savedCostUsd = count === null ? null : count === 0 ? 0 : Number.isFinite(cost) && cost > 0 ? cost : null;
  const prices = freshPrices(state, now);
  const history = count === null ? "unknown" : !count ? "empty" : rows.length !== count ? "partial" :
    rows.every(r => r.verifiedDeposits === true) ? "verified" : "legacy";
  let savedLiveUsd: number | null = null;
  if (history === "verified" && prices) {
    let value = 0;
    for (const row of rows) {
      for (const [mint, amount] of [[row.inMint, row.inLockAtomic], [row.outMint, row.outLockAtomic]]) {
        if (amount === "0") continue;
        const decimals = state.tokens?.find(token => token.mint === mint)?.decimals;
        const price = prices[mint];
        if (!/^\d+$/.test(amount) || decimals == null || !Number.isInteger(decimals) || decimals < 0 ||
            decimals > 18 || !Number.isFinite(price) || price <= 0) {
          value = NaN;
          break;
        }
        value += Number(amount) / 10 ** decimals * price;
      }
    }
    if (Number.isFinite(value) && value > 0) savedLiveUsd = value;
  }
  const upnlUsd = savedLiveUsd !== null && savedCostUsd && rows.every(r => r.usdLocked > 0)
    ? savedLiveUsd - savedCostUsd : null;
  const uptake = !wallet && hub.uptake && hub.uptake.houseLocks + hub.uptake.otherLocks === count &&
    hub.uptake.houseWallets + hub.uptake.otherWallets === hub.uniqueSavers ? hub.uptake : null;
  return {
    ok: true, version: 2, asOf: now, scope: wallet ? "wallet" : "global", wallet, history,
    house: wallet ? rank?.house ?? (rows.some(r => r.house) ? true : null) : null,
    uptake, lockCount: count, uniqueSavers: wallet ? count === null ? null : Number(count > 0) : hub.uniqueSavers,
    savedCostUsd, savedLiveUsd, pricesAsOf: prices ? state.pricesAsOf : null,
    upnlUsd, upnlPct: upnlUsd !== null && savedCostUsd ? upnlUsd / savedCostUsd * 100 : null,
    rakeFeesUsd: wallet ? null : rakeFeesUsd,
    yieldedUsd: null, paidUsd: null, totalEarnedUsd: null, totalEarnedPct: null,
    note: "Recorded deposits include rake. Spot change estimates their token basket, not LP returns. Rake fees cover two SOL/USDC positions only.",
  };
}

export type CounterResponse = ReturnType<typeof counters>;

export function formatCounter(value: number | null, signed = false, percent = false): string {
  if (value === null || !Number.isFinite(value)) return "—";
  if (!value) return percent ? "0%" : "$0.00";
  const abs = Math.abs(value);
  const sign = value < 0 ? "-" : signed ? "+" : "";
  const digits = percent ? (abs < 0.1 ? 4 : 1) : abs < 0.01 ? 8 : abs < 1 ? 4 : 2;
  const decimal = abs < 10 ** -digits ? abs.toExponential(1) :
    abs.toLocaleString("en-US", {minimumFractionDigits: percent ? 0 : 2, maximumFractionDigits: digits});
  return percent ? `${sign}${decimal}%` : `${sign}$${decimal}`;
}
