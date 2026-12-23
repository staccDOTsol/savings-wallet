import { useEffect, useState } from "react";
import { formatCounter, type CounterResponse } from "../../core/counters.ts";

interface LiveCountersStripProps {
  // Omitted only on public onboarding. An unresolved personal address stays personal.
  walletAddress?: string;
  apiBase?: string;
}

export function LiveCountersStrip({ walletAddress, apiBase = "" }: LiveCountersStripProps) {
  const [data, setData] = useState<CounterResponse | null>(null);
  const personal = walletAddress !== undefined;
  const wallet = walletAddress ?? null;
  const scope = personal ? "wallet" : "global";

  useEffect(() => {
    setData(null);
    if (wallet === "") return;
    const endpoint = apiBase.replace(/\/$/, "") + "/api/counters" + (wallet ? "?wallet=" + encodeURIComponent(wallet) : "");
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const pull = async () => {
      try {
        const res = await fetch(endpoint, { cache: "no-store", signal: controller.signal });
        const json = res.ok ? (await res.json()) as CounterResponse : null;
        if (!controller.signal.aborted) setData(json?.ok && json.version === 2 ? json : null);
      } catch {
        if (!controller.signal.aborted) setData(null);
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(pull, 15_000);
      }
    };
    void pull();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [wallet, apiBase]);

  // Match on render too. A previous account's response can still be in React
  // state on the frame before the new effect runs.
  const active = data?.scope === scope && data.wallet === wallet ? data : null;
  const count = active?.lockCount;
  const recorded = count == null ? "Unavailable" : `${count} lock${count === 1 ? "" : "s"}`;
  const change = active?.upnlUsd ?? null;
  const coverage = !active ? "Feed unavailable" : active.history === "legacy" ? "Older records" :
    active.history === "partial" ? "Partial history" : active.history === "unknown" ? "Outside feed" :
    active.history === "empty" ? "No records" : "Price unavailable";
  const uptake = active?.uptake;

  return (
    <section className="sw-counters-grid" aria-label={personal ? "This account’s lock records" : "Global lock records"}>
      <div className="sw-counter-tile">
        <div className="sw-counter-kicker">{personal ? "This account" : "Global"} · {recorded}</div>
        <div className="sw-counter-val tnum">{formatCounter(active?.savedCostUsd ?? null)}</div>
        <div className="sw-counter-sub tnum">
          {active ? "Recorded incl. rake" : "Data unavailable"}
          {active?.house ? " · House" : ""}
          {uptake && <div>{uptake.houseLocks} house · {uptake.otherLocks} other locks<br />{uptake.otherWallets} unattributed wallets</div>}
        </div>
      </div>
      <div className="sw-counter-tile">
        <div className="sw-counter-kicker">{personal ? "Account yield" : "Rake fees owed"}</div>
        <div className="sw-counter-val tnum">{formatCounter(personal ? active?.yieldedUsd ?? null : active?.rakeFeesUsd ?? null)}</div>
        <div className="sw-counter-sub">{personal ? "Yield & payouts untracked" : "2 SOL/USDC positions"}</div>
      </div>
      <div className="sw-counter-tile">
        <div className="sw-counter-kicker">Spot change</div>
        <div className={`sw-counter-val tnum ${!change ? "" : change < 0 ? "sw-counter-val--neg" : "sw-counter-val--pos"}`}>
          {formatCounter(change, true)}
        </div>
        <div className="sw-counter-sub tnum">
          {change == null || !active ? coverage :
            `${formatCounter(active.upnlPct, true, true)} · Basket ${formatCounter(active.savedLiveUsd)}`}
        </div>
      </div>
    </section>
  );
}
