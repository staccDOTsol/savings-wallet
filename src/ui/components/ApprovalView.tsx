import type { RequotePreview } from "../../core/jupiter-requote.ts";
import { useEffect, useMemo, useState } from "react";
import {
  PRESET_ALLDOMAINS_TLDS,
  inspectAllDomains,
  loadDefaultRegisterTld,
  normalizeTld,
  saveDefaultRegisterTld,
  type AllDomainsQuote,
} from "../../core/alldomains.ts";
import { isSliceableFungible } from "../token-delta.ts";
import { fmtSigned, fmtSol, labelProgram } from "../constants.ts";
import type { ApprovalRequest, AutoSaveLegPreview, AutoSaveMode, SimDelta } from "../types.ts";

interface ApprovalApproveOpts {
  enableOriginAutoApprove?: boolean;
  unlockPassword?: string;
  registerDomainQuote?: AllDomainsQuote | null;
  autoSave?: boolean;
  autoSaveInBps?: number;
  feePayerPubkey?: string;
  replacementId?: string;
}

interface ConfirmedTxInfo {
  signature: string;
  slot?: number;
  solscanUrl: string;
  replacement?: boolean;
  autoSaved?: boolean;
  autoSaveLamports?: string;
  autoSaveReusedPos?: boolean;
  autoSaveFallback?: string;
}

interface ApprovalViewProps {
  request: ApprovalRequest;
  txSimEnabled: boolean;
  autoSaveEnabled: boolean;
  showAutoSave?: boolean;
  rpcUrl: string;
  readOnly?: boolean;
  extLocked?: boolean;
  setupRequired?: boolean;
  directBroadcastSwig?: boolean;
  replacement?: RequotePreview|null;
  feePayerAddress?: string | null;
  feePayerOptions?: Array<{pubkey: string; label: string}>;
  confirmedTx?: ConfirmedTxInfo | null;
  originAutoApproved?: boolean;
  busy?: boolean;
  error?: string | null;
  onToggleAutoSave?: (enabled: boolean) => void;
  onAutoSaveRatesChange?: (inBps: number, outBps: number) => void;
  onApprove: (opts?: ApprovalApproveOpts) => void;
  onReject: () => void;
  onDone?: () => void;
  onSwitchToEoa?: () => void;
}

function fmtBpsPct(bps: number): string {
  return `${(bps / 100).toFixed(2)}%`;
}

function fmtLockAmt(val: number, symbol: string): string {
  const dec = symbol === "SOL" || symbol === "toroSOL" ? 6 : 4;
  if (val > 0 && val < 10 ** -dec) return val.toFixed(dec + 2).replace(/0+$/, "");
  return val.toFixed(dec).replace(/\.?0+$/, "") || "0";
}

function deriveLeg(direction: "in" | "out", delta: SimDelta | undefined, bps: number): AutoSaveLegPreview | null {
  if (!delta) return null;
  const deltaAbsUi = Math.abs(delta.deltaUi);
  if (deltaAbsUi <= 0) return null;
  const lockUi = (deltaAbsUi * bps) / 10_000;
  const rake331nUi = lockUi * 0.1;
  const userSaveUi = lockUi - rake331nUi;
  return {
    direction,
    symbol: delta.symbol,
    mint: delta.mint,
    decimals: delta.decimals ?? 9,
    deltaAbsUi,
    bps,
    lockUi,
    userSaveUi,
    rake331nUi,
  };
}

function modePillLabel(mode: AutoSaveMode): string {
  switch (mode) {
    case "append-v1":
      return "Follow-up Preview";
    case "followup-lock":
      return "Follow-up Lock";
    case "unsupported-mint":
      return "No 12Nq Pool";
    case "no-delta":
      return "Skipped";
  }
}

export function ApprovalView({
  request,
  txSimEnabled,
  autoSaveEnabled,
  showAutoSave = false,
  rpcUrl,
  readOnly = false,
  extLocked = false,
  setupRequired = false,
  directBroadcastSwig = false,
  replacement = null,
  feePayerAddress = null,
  feePayerOptions = [],
  confirmedTx = null,
  originAutoApproved = false,
  busy = false,
  error = null,
  onToggleAutoSave,
  onAutoSaveRatesChange,
  onApprove,
  onReject,
  onDone,
  onSwitchToEoa,
}: ApprovalViewProps) {
  const [localOn, setLocalOn] = useState(autoSaveEnabled);
  const [chosenFeePayer, setChosenFeePayer] = useState("");
  useEffect(() => { setChosenFeePayer(""); }, [request.id, feePayerAddress]);
  const feeProblem = /InsufficientFundsForFee/i.test(error ?? "");
  const alternateFeePayer = Boolean(chosenFeePayer && chosenFeePayer !== feePayerAddress);
  const [inBps, setInBps] = useState(request.autoSave?.inBps ?? 45);
  const [outBps, setOutBps] = useState(request.autoSave?.outBps ?? 45);
  const [trustOrigin, setTrustOrigin] = useState(false);
  const [unlockPw, setUnlockPw] = useState("");
  const [deltaMeta, setDeltaMeta] = useState<Record<string, { symbol?: string; logoUrl?: string | null }>>({});

  // Optional default-OFF "Register domain?" (always AllDomains, defaults to saved default TLD = .stacc)
  const [regChecked, setRegChecked] = useState(false);
  const [regLabel, setRegLabel] = useState(request.mintInit?.suggestedLabel ?? "");
  const [regTld, setRegTld] = useState("stacc");
  const [regDefaultTld, setRegDefaultTld] = useState("stacc");
  const [regQuote, setRegQuote] = useState<AllDomainsQuote | null>(null);
  const [regChecking, setRegChecking] = useState(false);
  const [regErr, setRegErr] = useState<string | null>(null);

  useEffect(() => {
    setLocalOn(autoSaveEnabled);
  }, [autoSaveEnabled]);

  useEffect(() => {
    if (request.autoSave) {
      setInBps(request.autoSave.inBps);
      setOutBps(request.autoSave.outBps);
    }
  }, [request.id, request.autoSave]);

  useEffect(() => {
    setRegChecked(false);
    setRegLabel(request.mintInit?.suggestedLabel ?? "");
    setRegQuote(null);
    setRegErr(null);
    void loadDefaultRegisterTld().then((t) => {
      setRegDefaultTld(t);
      setRegTld(t);
    });
  }, [request.id, request.mintInit?.suggestedLabel]);

  // Resolve real symbols/logos for delta mints via CF-edge-cached /api/token-meta
  useEffect(() => {
    const mints = Array.from(
      new Set((request.simulation?.deltas ?? []).map((d) => d.mint).filter((m): m is string => Boolean(m))),
    ).slice(0, 20);
    if (mints.length === 0) return;
    let alive = true;
    const isExt = typeof location !== "undefined" && /^(chrome|moz)-extension:/i.test(location.protocol);
    const base = isExt ? "https://wallet.lping.fun" : "";
    fetch(`${base}/api/token-meta?mints=${encodeURIComponent(mints.join(","))}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((j: { meta?: Record<string, { symbol?: string; logoUrl?: string | null }> } | null) => {
        if (alive && j?.meta) setDeltaMeta(j.meta);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [request.id, request.simulation?.deltas]);

  useEffect(() => {
    if (!regChecked || !request.mintInit?.isMintInit) {
      setRegQuote(null);
      setRegErr(null);
      return;
    }
    const trimmed = regLabel.trim();
    if (!trimmed) {
      setRegQuote(null);
      setRegErr(null);
      return;
    }
    let alive = true;
    setRegChecking(true);
    setRegErr(null);
    const timer = setTimeout(() => {
      void inspectAllDomains(trimmed, regTld, rpcUrl, 1)
        .then((q) => {
          if (alive) setRegQuote(q);
        })
        .catch((e) => {
          if (alive) {
            setRegQuote(null);
            setRegErr(e instanceof Error ? e.message : "Lookup failed");
          }
        })
        .finally(() => {
          if (alive) setRegChecking(false);
        });
    }, 350);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [regChecked, regLabel, regTld, rpcUrl, request.mintInit?.isMintInit]);

  const versionBadge =
    request.version === "v1"
      ? "Tx v1 (0x81)"
      : request.version === "v0"
        ? "Tx v0 (0x80)"
        : "Legacy";

  const pct = Math.min(100, Math.round((request.wireBytes / Math.max(1, request.maxWireBytes)) * 100));
  const overLimit = request.wireBytes > request.maxWireBytes;
  const sim = txSimEnabled ? request.simulation : null;
  const simFailed = Boolean(sim && sim.attempted && !sim.ok);
  const hasRiskDelta = Boolean(sim?.deltas.some((d) => d.isRisk));

  const autoSaveCalc = useMemo(() => {
    if (request.kind === "signMessage") return null;
    const rawDeltas = (sim?.deltas ?? []).filter(isSliceableFungible);
    const nonFeeNeg = rawDeltas.filter((d) =>
      d.deltaUi < 0 && !(d.symbol === "SOL" && Math.abs(d.deltaUi) <= 0.00005),
    );
    const positives = rawDeltas.filter((d) => d.deltaUi > 0);
    const primaryIn = [...nonFeeNeg].sort((a, b) => Math.abs(b.deltaUi) - Math.abs(a.deltaUi))[0];
    const primaryOut = [...positives].sort((a, b) => b.deltaUi - a.deltaUi)[0];

    const hasIn = Boolean(primaryIn);
    const hasOut = Boolean(primaryOut);
    const effInBps = hasIn ? inBps : 0;
    const effOutBps = hasOut ? outBps : 0;
    const legsMask = (hasIn && effInBps > 0 ? 9 : 0) | (hasOut && effOutBps > 0 ? 10 : 0);

    const inLeg = hasIn ? deriveLeg("in", primaryIn, effInBps) : null;
    const outLeg = hasOut ? deriveLeg("out", primaryOut, effOutBps) : null;

    let mode: AutoSaveMode = request.autoSave?.mode ?? "no-delta";
    if (!hasIn && !hasOut) {
      mode = "no-delta";
    } else if (!request.autoSave?.mode || request.autoSave.mode === "no-delta") {
      mode = "followup-lock";
    }

    return {
      hasAny: hasIn || hasOut,
      inLeg,
      outLeg,
      effInBps,
      effOutBps,
      legsMask,
      mode,
      note: request.autoSave?.note,
    };
  }, [request.kind, request.autoSave, sim?.deltas, inBps, outBps]);

  const handleToggle = () => {
    const next = !localOn;
    setLocalOn(next);
    onToggleAutoSave?.(next);
  };

  const updateInBps = (v: number) => {
    setInBps(v);
    onAutoSaveRatesChange?.(v, outBps);
  };

  const updateOutBps = (v: number) => {
    setOutBps(v);
    onAutoSaveRatesChange?.(inBps, v);
  };

  const handleSetDefaultTld = async () => {
    const saved = await saveDefaultRegisterTld(regTld);
    setRegDefaultTld(saved);
    setRegTld(saved);
  };

  const needsUnlock = extLocked;
  const regBlocking = regChecked && Boolean(request.mintInit?.isMintInit) && (!regQuote || !regQuote.available || regChecking);

  if (confirmedTx) {
    return (
      <section className="sw-card" aria-label="Transaction confirmed">
        <div className="sw-card-head">
          <div style={{ minWidth: 0 }}>
            <h1 className="sw-card-title" style={{ fontSize: 15 }}>
              {confirmedTx.replacement ? "Replacement AMM swap confirmed" : "Swig signV2 Confirmed"}
            </h1>
            <div className="sw-row-sub mono" style={{ marginTop: 2 }}>
              {confirmedTx.slot ? `Slot ${confirmedTx.slot.toLocaleString()}` : "Confirmed on Solana"}
            </div>
          </div>
          <span className="sw-badge sw-badge--accent">On-Chain ✓</span>
        </div>
        <div className="sw-well">
          <div className="sw-kv">
            <span className="sw-kv-k">Signature</span>
            <span className="sw-kv-v mono tnum">
              {confirmedTx.signature.slice(0, 6)}…{confirmedTx.signature.slice(-6)}
            </span>
          </div>
          <div className="sw-row-sub">
            {confirmedTx.replacement ? "Your reviewed new AMM route confirmed on-chain. The original Jupiter order was not executed." : "Broadcast directly via Swig PDA (dApp anti-tamper blocks modified return bytes)."}
          </div>
          {confirmedTx.autoSaved && (
            <div className="sw-kv">
              <span className="sw-kv-k">Auto-Save (Orca 12Nq)</span>
              <span className="sw-kv-v sw-kv-v--accent mono tnum">
                +{(Number(confirmedTx.autoSaveLamports ?? "0") / 1e9).toFixed(6).replace(/\.?0+$/, "")} SOL locked
                {confirmedTx.autoSaveReusedPos ? " (reused NFT)" : " (new T22 NFT)"}
              </span>
            </div>
          )}
          {!confirmedTx.autoSaved && confirmedTx.autoSaveFallback && (
            <div className="sw-row-sub">Swap only (Auto-Save skipped: {confirmedTx.autoSaveFallback})</div>
          )}
        </div>
        <div className="sw-approval-cta">
          <a
            href={confirmedTx.solscanUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="sw-btn sw-btn--primary sw-btn--full"
            style={{ textDecoration: "none" }}
          >
            View on Solscan →
          </a>
          <button
            type="button"
            className="sw-btn sw-btn--ghost sw-btn--full"
            onClick={() => (onDone ? onDone() : window.close())}
          >
            Done
          </button>
        </div>
      </section>
    );
  }

  if (setupRequired) {
    return (
      <section className="sw-card" aria-label="Wallet setup required">
        <h1 className="sw-card-title">{request.connection ? "Connect wallet" : "Wallet setup required"}</h1>
        <div className="sw-well">
          <span className="sw-section-kicker">Request from</span>
          <span className="mono" style={{ overflowWrap: "anywhere" }}>{request.origin}</span>
        </div>
        <p className="sw-row-sub" style={{ color: "var(--text)", lineHeight: 1.5, whiteSpace: "normal", overflowWrap: "anywhere" }}>
          Set up Savings Wallet in the toolbar, then reconnect.
        </p>
        <button type="button" className="sw-btn sw-btn--primary sw-btn--full" onClick={onReject}>Dismiss request</button>
      </section>
    );
  }

  if (replacement && !confirmedTx) return <section className="sw-card">
    <div className="sw-section-kicker">NEW JUPITER QUOTE • NOTHING SIGNED</div>
    <h2>Review replacement AMM swap</h2>
    <div className="sw-alert sw-alert--accent">The original {replacement.kind} cannot be authorized by this wallet. This is a different route, not the original RFQ or attestation. The dApp may report the original order as rejected.</div>
    <div className="sw-well"><b>Same input (atomic units)</b><span className="mono" style={{overflowWrap:"anywhere"}}>{replacement.inputAmount} · {replacement.inputMint}</span><b>Output mint</b><span className="mono" style={{overflowWrap:"anywhere"}}>{replacement.outputMint}</span><b>Original quoted / minimum</b><span>{replacement.oldOutput} / {replacement.oldMin} ({replacement.oldSlippageBps/100}% slippage)</span><b>Replacement quoted / minimum</b><span>{replacement.output} / {replacement.minimum} ({replacement.slippageBps/100}% slippage)</span><b>AMM route</b><span>{replacement.route}</span><b>Fee payer / estimated network fee</b><span className="mono" style={{overflowWrap:"anywhere"}}>{replacement.feePayer} · {replacement.feeLamports} lamports</span><b>Simulated fee payer net change</b><span>{replacement.payerDelta} lamports (includes any rent)</span><b>Raw simulation</b><span>{replacement.rawSim}</span><b>Swig wrapped simulation</b><span>Passed</span><b>Auto-save</b><span>{replacement.savings}</span></div>
    {error && <div className="sw-alert sw-alert--danger">{error}</div>}
    <button className="sw-btn sw-btn--primary sw-btn--full" disabled={busy||readOnly||extLocked} onClick={()=>onApprove({replacementId:replacement.id})}>{busy?"Checking reviewed swap…":"Approve reviewed replacement & broadcast"}</button>
    <button className="sw-btn sw-btn--ghost sw-btn--full" disabled={busy} onClick={onReject}>Reject both quotes</button>
  </section>;
  const ctaLabel = request.returnForCosign && !readOnly ? (busy ? "Signing approved message…" : needsUnlock ? "Unlock & approve co-sign" : "Approve & return for co-sign") : readOnly
    ? "Preview Only (Watch Wallet)"
    : busy
      ? directBroadcastSwig
        ? "Broadcasting Swig…"
        : "Signing…"
      : overLimit
        ? "Exceeds Wire Limit"
        : needsUnlock
          ? regChecked && regQuote?.available
            ? `Unlock & Register ${regQuote.domain}`
            : directBroadcastSwig
              ? "Unlock & Broadcast (Swig)"
              : "Unlock & Approve"
          : regChecked && regQuote?.available
            ? `Approve & Register ${regQuote.domain}`
            : feeProblem
              ? "Recheck fee payer & broadcast (Swig)"
              : simFailed
              ? (directBroadcastSwig ? "Re-simulate Swig & approve" : "Sign Anyway (Sim Failed)")
              : directBroadcastSwig
                ? "Approve & Broadcast (Swig)"
                : "Approve & Sign";

  return (
    <section className="sw-card" aria-label="Transaction approval">
      <div className="sw-card-head">
        <div style={{ minWidth: 0 }}>
          <h1 className="sw-card-title" style={{ fontSize: 15 }}>
            {request.connection ? "Connect wallet" : request.kind === "signMessage" ? "Sign Message" : "Review Transaction"}
          </h1>
          <div className="sw-row-sub mono" style={{ marginTop: 2, overflowWrap: "anywhere", whiteSpace: "normal" }}>
            {request.origin}
          </div>
        </div>
        <span className={`sw-badge ${request.version === "v1" ? "sw-badge--accent" : ""}`}>
          {request.connection ? "Address only" : request.kind === "signMessage" ? "Ed25519" : versionBadge}
        </span>
      </div>

      {request.kind === "signMessage" ? (
        <div className="sw-well">
          <span className="sw-section-kicker">{request.connection ? "Access" : "Message"}</span>
          <div className="mono" style={{ fontSize: 12, wordBreak: "break-word", color: "var(--text)" }}>
            {request.messageText ?? "(binary payload)"}
          </div>
        </div>
      ) : (
        <>
          <div className="sw-well">
            <div className="sw-kv">
              <span className="sw-kv-k">Wire Size</span>
              <span className={`sw-kv-v mono tnum ${overLimit ? "sw-kv-v--danger" : ""}`}>
                {request.wireBytes.toLocaleString()} / {request.maxWireBytes.toLocaleString()} B
              </span>
            </div>
            <div className="sw-wire-meter" aria-hidden="true">
              <div className="sw-wire-bar">
                <div
                  className={`sw-wire-fill ${overLimit ? "sw-wire-fill--danger" : ""}`}
                  style={{ width: `${pct}%` }}
                />
              </div>
            </div>
            {request.originalFeePayer && directBroadcastSwig && request.signerCount > 1 && /^https:\/\/(www\.)?jup\.ag$/.test(request.origin) && (
              <div className="sw-row-sub" style={{overflowWrap:"anywhere"}}>
                Jupiter original fee payer: {request.originalFeePayer}. Ultra may use a gas sponsor/market maker. Swig uses your selected outer fee payer only if the other signer is safely replaceable; no position reuse or EOA switch is required.
              </div>
            )}
            <div className="sw-kv">
              <span className="sw-kv-k">Signers</span>
              <span className="sw-kv-v tnum">
                {request.signerCount}
                {request.existingSigCount > 0 ? ` (${request.existingSigCount} pre-signed)` : ""}
              </span>
            </div>
          </div>

          {txSimEnabled && (
            <div className={`sw-well ${simFailed || hasRiskDelta ? "sw-well--danger" : ""}`}>
              <div className="sw-card-head">
                <span className="sw-section-kicker">Simulated Balance Deltas</span>
                {sim?.attempted ? (
                  <span className={`sw-badge ${sim.ok ? "sw-badge--accent" : "sw-badge--danger"}`}>
                    {sim.ok ? `${sim.unitsConsumed?.toLocaleString() ?? "—"} CU` : "Sim Failed"}
                  </span>
                ) : (
                  <span className="sw-badge">Pending</span>
                )}
              </div>

              {simFailed && (
                <div style={{ fontSize: 12, color: "var(--danger)", fontWeight: 600 }}>
                  {sim?.err ?? "Simulation reverted on-chain"}
                </div>
              )}

              {sim && sim.deltas.length > 0 ? (
                <div className="sw-kv-list">
                  {sim.deltas.map((d, idx) => {
                    const meta = d.mint ? deltaMeta[d.mint] : undefined;
                    const displayLabel = meta?.symbol ? meta.symbol : d.label;
                    const displaySymbol = meta?.symbol && (d.symbol === "T22" || d.symbol === "SPL" || d.symbol.includes("…")) ? meta.symbol : d.symbol;
                    return (
                    <div key={`${d.label}-${idx}`} className="sw-kv">
                      <span className="sw-kv-k" style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                        {meta?.logoUrl && (
                          <img
                            src={meta.logoUrl}
                            alt={displayLabel}
                            width={14}
                            height={14}
                            style={{ width: 14, height: 14, borderRadius: "50%", objectFit: "cover", flexShrink: 0 }}
                            onError={(e) => {
                              e.currentTarget.style.display = "none";
                            }}
                          />
                        )}
                        <span>{displayLabel}</span>
                        {d.isRisk && <span className="sw-badge sw-badge--danger">Risk</span>}
                      </span>
                      <span
                        className={`mono tnum ${d.deltaUi >= 0 ? "sw-delta-pos" : "sw-delta-neg"}`}
                      >
                        {d.deltaAtomic && d.decimals === undefined
                          ? `${d.deltaUi > 0 ? "+" : ""}${d.deltaAtomic} raw`
                          : fmtSigned(d.deltaUi, displaySymbol === "SOL" ? 5 : 4)} {displaySymbol}
                      </span>
                    </div>
                    );
                  })}
                </div>
              ) : (
                !simFailed && (
                  <div className="sw-row-sub">
                    {sim?.attempted ? "No net token delta detected" : "Simulation not yet run"}
                  </div>
                )
              )}
            </div>
          )}

          {sim && sim.programs.length > 0 && (
            <div className="sw-field">
              <span className="sw-section-kicker">Programs Invoked</span>
              <div className="sw-chip-row">
                {sim.programs.map((pid) => {
                  const lbl = labelProgram(pid);
                  const accent = lbl === "lp-zap" || lbl === "Swig" || lbl === "Orca Whirlpool";
                  return (
                    <span
                      key={pid}
                      className={`sw-chip ${accent ? "sw-chip--accent" : ""}`}
                      title={pid}
                    >
                      {lbl}
                    </span>
                  );
                })}
              </div>
            </div>
          )}

          {request.returnForCosign && <div className="sw-well">The app will sign its fresh position mint(s) against the approved final wire, then broadcast. Your authority signs only the simulated final message.</div>}
          <div className="sw-well">
            <div className="sw-kv">
              <span className="sw-kv-k">Network fee</span>
              <span className="sw-kv-v mono tnum">
                {sim ? `${fmtSol(sim.feeLamports / 1e9, 6)} SOL` : "~0.000005 SOL"}
              </span>
            </div>
            <div className="sw-kv">
              <span className="sw-kv-k">Est. rent</span>
              <span className="sw-kv-v mono tnum">
                {sim ? `${fmtSol(sim.rentLamports / 1e9, 5)} SOL` : "0 SOL"}
              </span>
            </div>
            {directBroadcastSwig && feePayerAddress && (
              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <span className="sw-kv-k">Outer fee payer (SOL network fees)</span>
                <span className="mono" style={{overflowWrap: "anywhere", fontSize: 10}}>{chosenFeePayer || feePayerAddress}</span>
                {request.kind !== "signAllTransactions" && feePayerOptions.some(a => a.pubkey !== feePayerAddress) && (
                  <select aria-label="Swig fee payer" value={chosenFeePayer} disabled={busy}
                    onChange={e => { setChosenFeePayer(e.target.value); setTrustOrigin(false); }}>
                    <option value="">Use authority account</option>
                    {feePayerOptions.filter(a => a.pubkey !== feePayerAddress).map(a =>
                      <option key={a.pubkey} value={a.pubkey}>{a.label} · {a.pubkey.slice(0, 6)}…{a.pubkey.slice(-4)}</option>)}
                  </select>
                )}
                {alternateFeePayer && <span className="sw-row-sub">Fee-only approval, maximum 0.001 SOL. The Swig authority does not change.</span>}
              </div>
            )}
            <div className="sw-kv">
              <span className="sw-kv-k">Active signer</span>
              <span className="sw-kv-v">{request.activeRoleLabel ?? "Direct EOA signer"}</span>
            </div>
          </div>

          {request.mintInit?.isMintInit && (
            <div className="sw-well sw-well--accent" style={{ gap: 7 }} aria-label="Register AllDomains domain">
              <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer", fontSize: 12, fontWeight: 600 }}>
                <input
                  type="checkbox"
                  checked={regChecked}
                  onChange={(e) => setRegChecked(e.target.checked)}
                  style={{ accentColor: "var(--accent)", width: 14, height: 14, flexShrink: 0 }}
                />
                <span>Register domain?</span>
                <span className="sw-badge mono" style={{ marginLeft: "auto", fontSize: 9.5 }}>
                  AllDomains · .{regDefaultTld}
                </span>
              </label>

              <div className="sw-row-sub" style={{ fontSize: 10.5 }}>
                Detected: {request.mintInit.reason ?? "Mint init"}
                {request.mintInit.mints[0] ? ` · ${request.mintInit.mints[0].slice(0, 6)}…` : ""}
              </div>

              {regChecked && (
                <>
                  <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) 82px", gap: 6 }}>
                    <input
                      type="text"
                      className="sw-input mono"
                      style={{ padding: "6px 9px", fontSize: 11.5 }}
                      value={regLabel}
                      onChange={(e) => setRegLabel(e.target.value)}
                      placeholder="domain name"
                      aria-label="Domain label"
                      spellCheck={false}
                      autoComplete="off"
                    />
                    <input
                      type="text"
                      className="sw-input mono"
                      style={{ padding: "6px 8px", fontSize: 11.5 }}
                      value={`.${regTld}`}
                      onChange={(e) => setRegTld(normalizeTld(e.target.value))}
                      list="sw-alldomains-tlds"
                      aria-label="AllDomains TLD"
                      spellCheck={false}
                    />
                    <datalist id="sw-alldomains-tlds">
                      {PRESET_ALLDOMAINS_TLDS.map((t) => (
                        <option key={t} value={`.${t}`} />
                      ))}
                    </datalist>
                  </div>

                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6, fontSize: 10.5 }}>
                    <button
                      type="button"
                      className="sw-chip mono"
                      style={{ cursor: "pointer", padding: "1px 6px", fontSize: 10 }}
                      onClick={() => void handleSetDefaultTld()}
                    >
                      {regTld === regDefaultTld ? `Default: .${regDefaultTld}` : `Set .${regTld} default`}
                    </button>
                    {regChecking && <span className="sw-row-sub">Checking…</span>}
                    {!regChecking && regQuote && (
                      <span className={`sw-badge ${regQuote.available ? "sw-badge--accent" : "sw-badge--danger"}`} style={{ fontSize: 10 }}>
                        {regQuote.available ? "Available ✓" : "Taken ✕"}
                      </span>
                    )}
                  </div>

                  {regErr && <div className="sw-alert sw-alert--danger" style={{ padding: "5px 8px", fontSize: 11 }}>{regErr}</div>}

                  {regQuote && regQuote.available && (
                    <div className="sw-kv-list" style={{ fontSize: 11 }}>
                      <div className="sw-kv">
                        <span className="sw-kv-k">Price (1y · {regQuote.domain})</span>
                        <span className="sw-kv-v mono tnum">{regQuote.priceUi} {regQuote.mintSymbol}</span>
                      </div>
                      <div className="sw-kv">
                        <span className="sw-kv-k">10% in-kind rake (70/10/10/10)</span>
                        <span className="sw-kv-v mono tnum">+{regQuote.rakeUi} {regQuote.mintSymbol}</span>
                      </div>
                      <div className="sw-kv">
                        <span className="sw-kv-k">Total</span>
                        <span className="sw-kv-v sw-kv-v--accent mono tnum">{regQuote.totalUi} {regQuote.mintSymbol}</span>
                      </div>
                      <div className="sw-row-sub" style={{ fontSize: 9.5, whiteSpace: "normal" }}>
                        Separate follow-up tx after approval · TLDHkysf… ({regQuote.feeRecipients.length} recip) + 10% rake → 70% TWAB / 10% 331n / 10% house2 / 10% house3
                      </div>
                    </div>
                  )}

                  {regQuote && !regQuote.available && regQuote.existingOwner && (
                    <div className="sw-row-sub mono" style={{ fontSize: 10.5 }}>
                      Owner: {regQuote.existingOwner.slice(0, 6)}…{regQuote.existingOwner.slice(-4)}
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {showAutoSave && autoSaveCalc && (
            <div
              className={`sw-autosave-card ${!localOn || !autoSaveCalc.hasAny ? "sw-autosave-card--off" : ""}`}
              aria-label="Universal Auto-Save"
            >
              <div className="sw-autosave-head">
                <div className="sw-autosave-title tnum">
                  <span>
                    Auto-Save · {fmtBpsPct(autoSaveCalc.effInBps)} IN / {fmtBpsPct(autoSaveCalc.effOutBps)} OUT
                  </span>
                  <span
                    className={`sw-badge ${
                      localOn && autoSaveCalc.hasAny && autoSaveCalc.mode !== "unsupported-mint"
                        ? "sw-badge--accent"
                        : ""
                    }`}
                  >
                    {modePillLabel(autoSaveCalc.mode)}
                  </span>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={localOn}
                  aria-label="Toggle Auto-Save"
                  className={`sw-switch ${localOn ? "sw-switch--on" : ""}`}
                  style={{ padding: 0 }}
                  onClick={handleToggle}
                />
              </div>

              {!autoSaveCalc.hasAny ? (
                <div className="sw-row-sub">No eligible amount for Auto-Save</div>
              ) : (
                localOn && (
                  <>
                    <div className="sw-autosave-sliders">
                      <label className="sw-slider-col">
                        <span className="sw-label tnum">
                          <span>IN lock</span>
                          <span className="mono">{fmtBpsPct(autoSaveCalc.effInBps)}</span>
                        </span>
                        <input
                          type="range"
                          className="sw-range"
                          min={0}
                          max={255}
                          step={5}
                          disabled={!autoSaveCalc.inLeg}
                          value={autoSaveCalc.effInBps}
                          onChange={(e) => updateInBps(Number(e.target.value))}
                        />
                      </label>
                      <label className="sw-slider-col">
                        <span className="sw-label tnum">
                          <span>OUT lock</span>
                          <span className="mono">{fmtBpsPct(autoSaveCalc.effOutBps)}</span>
                        </span>
                        <input
                          type="range"
                          className="sw-range"
                          min={0}
                          max={255}
                          step={5}
                          disabled={!autoSaveCalc.outLeg}
                          value={autoSaveCalc.effOutBps}
                          onChange={(e) => updateOutBps(Number(e.target.value))}
                        />
                      </label>
                    </div>

                    <div className="sw-kv-list">
                      {autoSaveCalc.inLeg && (
                        <div className="sw-kv">
                          <span className="sw-kv-k mono tnum">
                            IN Δ -{fmtLockAmt(autoSaveCalc.inLeg.deltaAbsUi, autoSaveCalc.inLeg.symbol)}{" "}
                            {autoSaveCalc.inLeg.symbol}
                          </span>
                          <span className="sw-kv-v sw-kv-v--accent mono tnum">
                            → lock {fmtLockAmt(autoSaveCalc.inLeg.lockUi, autoSaveCalc.inLeg.symbol)}{" "}
                            {autoSaveCalc.inLeg.symbol}
                          </span>
                        </div>
                      )}
                      {autoSaveCalc.outLeg && (
                        <div className="sw-kv">
                          <span className="sw-kv-k mono tnum">
                            OUT Δ +{fmtLockAmt(autoSaveCalc.outLeg.deltaAbsUi, autoSaveCalc.outLeg.symbol)}{" "}
                            {autoSaveCalc.outLeg.symbol}
                          </span>
                          <span className="sw-kv-v sw-kv-v--accent mono tnum">
                            → lock {fmtLockAmt(autoSaveCalc.outLeg.lockUi, autoSaveCalc.outLeg.symbol)}{" "}
                            {autoSaveCalc.outLeg.symbol}
                          </span>
                        </div>
                      )}
                      <div className="sw-row-sub">
                        {directBroadcastSwig
                          ? "Atomic in same 0x81 Swig tx · 90% your Orca NFT / 10% rake vault · ~0.002 SOL 1x NFT rent"
                          : "90% you · 10% 331n forever"}
                      </div>
                    </div>
                  </>
                )
              )}
            </div>
          )}
        </>
      )}

      {request.expectedAccount && (
        <div className="sw-well">
          <span className="sw-section-kicker">Requested account</span>
          <span className="mono" style={{ fontSize: 12, overflowWrap: "anywhere" }}>{request.expectedAccount}</span>
        </div>
      )}

      {needsUnlock && !readOnly && (
        <div className="sw-well" style={{ gap: 6 }}>
          <span className="sw-section-kicker">Vault Locked — Unlock in Place</span>
          <input
            type="password"
            className="sw-input"
            style={{ padding: "8px 10px", fontSize: 12.5 }}
            placeholder="Vault password"
            aria-label="Vault password"
            value={unlockPw}
            onChange={(e) => setUnlockPw(e.target.value)}
            autoFocus
            onKeyDown={(e) => {
              if (e.key === "Enter" && unlockPw && !busy && !overLimit && !regBlocking) {
                onApprove({
                  enableOriginAutoApprove: trustOrigin,
                  unlockPassword: unlockPw,
                  registerDomainQuote: regChecked && regQuote?.available ? regQuote : null,
                  ...(showAutoSave ? { autoSave: localOn, autoSaveInBps: inBps } : {}),
                });
              }
            }}
          />
        </div>
      )}

      {error && (
        <div className="sw-alert sw-alert--danger" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <span>{error}</span>
          {onSwitchToEoa && directBroadcastSwig && !feeProblem && !/jupiter|external authoriz|fee sponsor/i.test(error) && /swig|eoa pill|external signer|co-signed|privilegeescalation/i.test(error) && (
            <button
              type="button"
              className="sw-btn sw-btn--sm sw-btn--full"
              disabled={busy}
              onClick={onSwitchToEoa}
            >
              Switch to EOA & cancel request
            </button>
          )}
        </div>
      )}

      {!originAutoApproved && !alternateFeePayer && request.kind !== "signMessage" && (
        <label
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "7px 10px",
            borderRadius: 9,
            border: "1px solid var(--line)",
            background: "var(--surface-well)",
            fontSize: 11.5,
            color: "var(--text-sec)",
            cursor: "pointer",
          }}
        >
          <input
            type="checkbox"
            checked={trustOrigin}
            onChange={(e) => setTrustOrigin(e.target.checked)}
            style={{ accentColor: "var(--accent)", width: 14, height: 14, flexShrink: 0 }}
          />
          <span style={{ lineHeight: 1.3 }}>
            Auto-approve on <span className="mono" style={{ color: "var(--text)" }}>{request.origin.split("·")[0].trim().replace(/^https?:\/\//, "")}</span>{" "}
            (sim-checked, ≤ 0.1 SOL/tx)
          </span>
        </label>
      )}

      <div className="sw-approval-cta">
        <button
          type="button"
          className={`sw-btn sw-btn--full ${simFailed || overLimit ? "sw-btn--danger" : "sw-btn--primary"}`}
          disabled={busy || overLimit || readOnly || regBlocking || (needsUnlock && !unlockPw)}
          onClick={() =>
            onApprove({
              enableOriginAutoApprove: trustOrigin && !alternateFeePayer,
              ...(alternateFeePayer ? {feePayerPubkey: chosenFeePayer} : {}),
              ...(needsUnlock ? { unlockPassword: unlockPw } : {}),
              ...(regChecked && regQuote?.available ? { registerDomainQuote: regQuote } : {}),
              ...(showAutoSave ? { autoSave: localOn, autoSaveInBps: inBps } : {}),
            })
          }
        >
          {request.connection && !readOnly ? (busy ? "Connecting…" : needsUnlock ? "Unlock & connect" : "Connect") : ctaLabel}
        </button>
        <button
          type="button"
          className="sw-btn sw-btn--ghost sw-btn--full"
          disabled={busy}
          onClick={onReject}
        >
          Reject
        </button>
      </div>
    </section>
  );
}
