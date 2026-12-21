import { useEffect, useState } from "react";

interface CounterMetrics {
  lockCount: number;
  uniqueSavers: number;
  savedCostUsd: number;
  savedLiveUsd: number;
  yieldedUsd: number;
  paidUsd: number;
  upnlUsd: number;
  upnlPct: number;
  totalEarnedUsd: number;
  totalEarnedPct: number;
}

interface CountersApiResp extends CounterMetrics {
  ok: boolean;
  asOf: number;
  scope: "global" | "wallet";
  global?: CounterMetrics;
}

function fmtUsdPrecise(val: number): string {
  if (!Number.isFinite(val)) return "$0.00";
  const abs = Math.abs(val);
  const sign = val < 0 ? "-" : "";
  if (abs === 0) return "$0.00";
  if (abs < 0.01) return `${sign}$${abs.toFixed(4)}`;
  if (abs < 1) return `${sign}$${abs.toFixed(3)}`;
  return `${sign}$${abs.toFixed(2)}`;
}

function fmtUsdSub(val: number): string {
  if (!Number.isFinite(val) || Math.abs(val) < 0.00005) return "$0";
  return fmtUsdPrecise(val);
}

function fmtSignedUsd(val: number): string {
  if (!Number.isFinite(val) || Math.abs(val) < 0.0000005) return "+$0.00";
  return val > 0 ? `+${fmtUsdPrecise(val)}` : fmtUsdPrecise(val);
}

function fmtSignedPct(val: number): string {
  if (!Number.isFinite(val) || val === 0) return "+0.0%";
  const sign = val > 0 ? "+" : "";
  return `${sign}${val.toFixed(1)}%`;
}

interface LiveCountersStripProps {
  walletAddress?: string;
  apiBase?: string;
}

export function LiveCountersStrip({ walletAddress, apiBase = "" }: LiveCountersStripProps) {
  const [data, setData] = useState<CountersApiResp | null>(null);
  const [preferGlobal, setPreferGlobal] = useState(false);

  useEffect(() => {
    let alive = true;
    const base = apiBase.replace(/\/$/, "");
    const qs = walletAddress ? `?wallet=${encodeURIComponent(walletAddress)}` : "";
    const endpoint = `${base}/api/counters${qs}`;

    const pull = async () => {
      try {
        const res = await fetch(endpoint, { headers: { accept: "application/json" } });
        if (!res.ok) return;
        const json = (await res.json()) as CountersApiResp;
        if (alive && json?.ok) setData(json);
      } catch {
        // silent retry next interval
      }
    };

    void pull();
    const timer = setInterval(() => void pull(), 15_000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [walletAddress, apiBase]);

  const hasWalletLocks = Boolean(data && data.scope === "wallet" && data.lockCount > 0);
  const showGlobal = !hasWalletLocks || preferGlobal;
  const active: CounterMetrics | null = data
    ? showGlobal && data.global
      ? data.global
      : data
    : null;

  const realizedUsd = active ? active.yieldedUsd + active.paidUsd : 0;
  const upnlUsd = active?.upnlUsd ?? 0;
  const isUpnlNeg = upnlUsd < 0;

  return (
    <section className="sw-counters-grid" aria-label="Realtime savings counters">
      <div className="sw-counter-tile">
        <div className="sw-counter-kicker">
          <span>Locked Forever</span>
          {hasWalletLocks ? (
            <button
              type="button"
              onClick={() => setPreferGlobal((v) => !v)}
              style={{
                background: "none",
                border: "none",
                padding: 0,
                fontSize: 10,
                fontWeight: 600,
                color: "var(--accent-hi)",
              }}
            >
              {preferGlobal ? "Global" : "Mine"}
            </button>
          ) : (
            <span className="sw-live-dot">Sunk</span>
          )}
        </div>
        <div className="sw-counter-val tnum">
          {active ? fmtUsdPrecise(active.savedCostUsd) : "$—"}
        </div>
        <div className="sw-counter-sub tnum">
          {active
            ? `${active.lockCount} ${active.lockCount === 1 ? "lock" : "locks"} · spot ${fmtUsdSub(active.savedLiveUsd)}`
            : "Sunk LP principal"}
        </div>
      </div>

      <div className="sw-counter-tile">
        <div className="sw-counter-kicker">
          <span>Earned</span>
          <span className="sw-live-dot">Live</span>
        </div>
        <div className="sw-counter-val tnum sw-counter-val--pos">
          {active ? fmtSignedUsd(realizedUsd) : "$—"}
        </div>
        <div className="sw-counter-sub tnum">
          {active
            ? `Yield ${fmtUsdSub(active.yieldedUsd)} · Paid ${fmtUsdSub(active.paidUsd)}`
            : "Realized fees"}
        </div>
      </div>

      <div className="sw-counter-tile">
        <div className="sw-counter-kicker">
          <span>uPnL</span>
          <span className="sw-live-dot">Live</span>
        </div>
        <div
          className={`sw-counter-val tnum ${
            active ? (isUpnlNeg ? "sw-counter-val--neg" : "sw-counter-val--pos") : ""
          }`}
        >
          {active ? `${fmtSignedUsd(upnlUsd)}` : "$—"}
        </div>
        <div className="sw-counter-sub tnum">
          {active
            ? `${fmtSignedPct(active.upnlPct)} · Net ${fmtSignedUsd(active.totalEarnedUsd)}`
            : "Unrealized on lock"}
        </div>
      </div>
    </section>
  );
}
