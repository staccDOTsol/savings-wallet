import { useEffect, useMemo, useState } from "react";
import { fmtSigned, fmtSol, labelProgram } from "../constants.ts";
import type { ApprovalRequest, AutoSaveLegPreview, AutoSaveMode, SimDelta } from "../types.ts";

interface ApprovalViewProps {
  request: ApprovalRequest;
  txSimEnabled: boolean;
  autoSaveEnabled: boolean;
  readOnly?: boolean;
  originAutoApproved?: boolean;
  busy?: boolean;
  error?: string | null;
  onToggleAutoSave?: (enabled: boolean) => void;
  onAutoSaveRatesChange?: (inBps: number, outBps: number) => void;
  onApprove: (opts?: { enableOriginAutoApprove?: boolean }) => void;
  onReject: () => void;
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
    decimals: delta.symbol === "SOL" || delta.symbol === "toroSOL" ? 9 : 6,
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
      return "0x81 Append";
    case "followup-lock":
      return "Follow-up Lock";
    case "unsupported-mint":
      return "No 12Nq Pool";
    case "no-delta":
      return "No Delta";
  }
}

export function ApprovalView({
  request,
  txSimEnabled,
  autoSaveEnabled,
  readOnly = false,
  originAutoApproved = false,
  busy = false,
  error = null,
  onToggleAutoSave,
  onAutoSaveRatesChange,
  onApprove,
  onReject,
}: ApprovalViewProps) {
  const [localOn, setLocalOn] = useState(autoSaveEnabled);
  const [inBps, setInBps] = useState(request.autoSave?.inBps ?? 45);
  const [outBps, setOutBps] = useState(request.autoSave?.outBps ?? 45);
  const [trustOrigin, setTrustOrigin] = useState(false);

  useEffect(() => {
    setLocalOn(autoSaveEnabled);
  }, [autoSaveEnabled]);

  useEffect(() => {
    if (request.autoSave) {
      setInBps(request.autoSave.inBps);
      setOutBps(request.autoSave.outBps);
    }
  }, [request.id, request.autoSave]);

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

  // Derive literal IN / OUT legs (excl. base tx fee 0.000005..0.00005 SOL when other deltas exist)
  const autoSaveCalc = useMemo(() => {
    if (request.kind === "signMessage") return null;
    const rawDeltas = sim?.deltas ?? [];
    const nonFeeNeg = rawDeltas.filter((d) => {
      if (d.deltaUi >= 0) return false;
      const isTinyFee =
        d.symbol === "SOL" && Math.abs(d.deltaUi) <= 0.00005 && rawDeltas.length > 1;
      return !isTinyFee;
    });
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
      mode = request.version === "v1" && request.wireBytes <= 3200 ? "append-v1" : "followup-lock";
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
  }, [request.kind, request.autoSave, request.version, request.wireBytes, sim?.deltas, inBps, outBps]);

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

  return (
    <section className="sw-card" aria-label="Transaction approval">
      <div className="sw-card-head">
        <div>
          <h1 className="sw-card-title" style={{ fontSize: 15 }}>
            {request.kind === "signMessage" ? "Sign Message" : "Review Transaction"}
          </h1>
          <div className="sw-row-sub mono" style={{ marginTop: 2 }}>
            {request.origin}
          </div>
        </div>
        <span className={`sw-badge ${request.version === "v1" ? "sw-badge--accent" : ""}`}>
          {request.kind === "signMessage" ? "Ed25519" : versionBadge}
        </span>
      </div>

      {request.kind === "signMessage" ? (
        <div className="sw-well">
          <span className="sw-section-kicker">Message</span>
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
                  {sim.deltas.map((d, idx) => (
                    <div key={`${d.label}-${idx}`} className="sw-kv">
                      <span className="sw-kv-k" style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                        <span>{d.label}</span>
                        {d.isRisk && <span className="sw-badge sw-badge--danger">Risk</span>}
                      </span>
                      <span
                        className={`mono tnum ${d.deltaUi >= 0 ? "sw-delta-pos" : "sw-delta-neg"}`}
                      >
                        {fmtSigned(d.deltaUi, d.symbol === "SOL" ? 5 : 4)} {d.symbol}
                      </span>
                    </div>
                  ))}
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
            <div className="sw-kv">
              <span className="sw-kv-k">Active Swig role</span>
              <span className="sw-kv-v">{request.activeRoleLabel ?? "Direct EOA signer"}</span>
            </div>
          </div>

          {autoSaveCalc && (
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
                <div className="sw-row-sub">No token delta — skipping Auto-Save</div>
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
                        90% you · 10% 331n forever
                        {autoSaveCalc.mode === "followup-lock" ? " · separate follow-up tx" : ""}
                      </div>
                      {autoSaveCalc.note && (
                        <div className="sw-row-sub" style={{ whiteSpace: "normal" }}>
                          {autoSaveCalc.note}
                        </div>
                      )}
                    </div>
                  </>
                )
              )}
            </div>
          )}
        </>
      )}

      {error && <div className="sw-alert sw-alert--danger">{error}</div>}

      {!originAutoApproved && request.kind !== "signMessage" && (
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
          disabled={busy || overLimit || readOnly}
          onClick={() => onApprove({ enableOriginAutoApprove: trustOrigin })}
        >
          {readOnly
            ? "Preview Only (Watch Wallet)"
            : busy
              ? "Signing…"
              : overLimit
                ? "Exceeds Wire Limit"
                : simFailed
                  ? "Sign Anyway (Sim Failed)"
                  : "Approve & Sign"}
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
