import { useState } from "react";
import { fmtSol, shortAddr } from "../constants.ts";
import { SendGlyph } from "./Icons.tsx";

export interface PinnedContact {
  label: string;
  address: string;
  accent?: boolean;
}

interface SendViewProps {
  solBalance: number;
  pinnedContacts?: PinnedContact[];
  busy?: boolean;
  error?: string | null;
  onPreviewSend: (toAddress: string, amountSol: string) => Promise<void>;
  onCancel: () => void;
}

export function SendView({
  solBalance,
  pinnedContacts = [],
  busy = false,
  error = null,
  onPreviewSend,
  onCancel,
}: SendViewProps) {
  const [to, setTo] = useState(pinnedContacts[0]?.address ?? "");
  const [amount, setAmount] = useState("0.01");
  const [localErr, setLocalErr] = useState<string | null>(null);

  const displayedErr = localErr ?? error;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLocalErr(null);
    const trimmed = to.trim();
    const num = Number(amount);
    if (trimmed.length < 2) {
      setLocalErr("Enter a Solana address or domain (.stacc, .sol, .bonk…).");
      return;
    }
    if (!Number.isFinite(num) || num <= 0) {
      setLocalErr("Enter an amount greater than 0.");
      return;
    }
    if (num > solBalance) {
      setLocalErr("Insufficient SOL balance.");
      return;
    }
    await onPreviewSend(trimmed, amount);
  }

  return (
    <section className="sw-card" aria-label="Send SOL">
      <div className="sw-card-head">
        <h2 className="sw-card-title" style={{ fontSize: 15 }}>Send SOL</h2>
        <button type="button" className="sw-btn sw-btn--xs" onClick={onCancel}>
          Back
        </button>
      </div>

      {pinnedContacts.length > 0 && (
        <div className="sw-field">
          <span className="sw-label">
            <span>Pinned</span>
            <span className="mono">1-tap</span>
          </span>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {pinnedContacts.map((c) => {
              const active = to.trim() === c.address;
              return (
                <button
                  key={`${c.label}-${c.address}`}
                  type="button"
                  className={`sw-chip mono ${active || c.accent ? "sw-chip--accent" : ""}`}
                  style={{ cursor: "pointer", padding: "4px 9px", fontSize: 11 }}
                  onClick={() => setTo(c.address)}
                  title={c.address}
                >
                  <strong style={{ fontFamily: "var(--font-sans, inherit)" }}>{c.label}</strong>
                  <span>{shortAddr(c.address, 4, 4)}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <label className="sw-field">
          <span className="sw-label">
            <span>Recipient</span>
            <span className="mono">Address or domain</span>
          </span>
          <input
            type="text"
            className="sw-input mono"
            style={{ fontSize: 12 }}
            value={to}
            onChange={(e) => setTo(e.target.value)}
            placeholder="Address, name (.stacc default), or .sol"
            autoComplete="off"
            spellCheck={false}
          />
        </label>

        <label className="sw-field">
          <span className="sw-label">
            <span>Amount (SOL)</span>
            <button
              type="button"
              className="mono"
              style={{ background: "none", border: "none", color: "var(--accent-hi)", padding: 0, fontSize: 11 }}
              onClick={() => setAmount(Math.max(0, solBalance - 0.001).toFixed(4))}
            >
              Max: {fmtSol(solBalance, 4)}
            </button>
          </span>
          <input
            type="text"
            inputMode="decimal"
            className="sw-input sw-input-lg tnum"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            placeholder="0.00"
          />
        </label>

        {displayedErr && <div className="sw-alert sw-alert--danger">{displayedErr}</div>}

        <div className="sw-well">
          <div className="sw-kv">
            <span className="sw-kv-k">Est. network fee</span>
            <span className="sw-kv-v mono tnum">~0.000005 SOL</span>
          </div>
          <div className="sw-kv">
            <span className="sw-kv-k">Signing flow</span>
            <span className="sw-kv-v">Simulate → Approve</span>
          </div>
        </div>

        <button
          type="submit"
          className="sw-btn sw-btn--primary sw-btn--full"
          disabled={busy}
        >
          <SendGlyph size={14} />
          <span>{busy ? "Simulating…" : "Review Transfer"}</span>
        </button>
      </form>
    </section>
  );
}
