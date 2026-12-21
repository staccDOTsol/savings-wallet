import { useEffect, useState } from "react";
import {
  countSeedWords,
  derivePreviewAccountsFromMnemonic,
  isValidSeedPhrase,
} from "../../core/mnemonic.ts";
import type { PublicAccountSummary } from "../../core/vault.ts";
import { shortAddr } from "../constants.ts";
import { CheckGlyph, CopyGlyph } from "./Icons.tsx";

type AddMode = null | "seed" | "key" | "watch";

interface AccountSwitcherProps {
  accounts: PublicAccountSummary[];
  activeAccountId: string;
  hasHdSeed: boolean;
  onSelect: (accountId: string) => Promise<void>;
  onCreateNext: () => Promise<void>;
  onAddSeed: (phrase: string, accountIndex: number, passphrase?: string, label?: string) => Promise<void>;
  onAddKey: (secretKey: string, label?: string) => Promise<void>;
  onAddWatch: (pubkey: string, label?: string) => Promise<void>;
  onRemove: (accountId: string) => Promise<void>;
  onRevealSecret: (accountId: string) => {
    pubkey: string;
    secretKeyB58?: string;
    mnemonic?: string;
    derivationPath?: string;
  } | null;
  onExportBackup: () => Promise<void>;
  onClose: () => void;
}

export function AccountSwitcher({
  accounts,
  activeAccountId,
  hasHdSeed,
  onSelect,
  onCreateNext,
  onAddSeed,
  onAddKey,
  onAddWatch,
  onRemove,
  onRevealSecret,
  onExportBackup,
  onClose,
}: AccountSwitcherProps) {
  const [addMode, setAddMode] = useState<AddMode>(null);
  const [seedInput, setSeedInput] = useState("");
  const [seedIdx, setSeedIdx] = useState(0);
  const [seedPass, setSeedPass] = useState("");
  const [seedPreviews, setSeedPreviews] = useState<Array<{ index: number; path: string; pubkey: string }>>([]);
  const [keyInput, setKeyInput] = useState("");
  const [watchInput, setWatchInput] = useState("");
  const [labelInput, setLabelInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [revealed, setRevealed] = useState<{
    accountId: string;
    pubkey: string;
    secretKeyB58?: string;
    mnemonic?: string;
    derivationPath?: string;
  } | null>(null);
  const [copiedField, setCopiedField] = useState<string | null>(null);

  const seedValid = isValidSeedPhrase(seedInput);
  const seedWords = countSeedWords(seedInput);

  useEffect(() => {
    if (addMode !== "seed" || !seedValid) {
      setSeedPreviews([]);
      return;
    }
    let alive = true;
    void derivePreviewAccountsFromMnemonic(seedInput, 3, seedPass).then((rows) => {
      if (alive) setSeedPreviews(rows);
    });
    return () => {
      alive = false;
    };
  }, [addMode, seedInput, seedPass, seedValid]);

  async function copy(text: string, tag: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField(tag);
      setTimeout(() => setCopiedField(null), 1400);
    } catch {
      // ignore
    }
  }

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setErr(null);
    try {
      await fn();
      setAddMode(null);
      setSeedInput("");
      setSeedPass("");
      setKeyInput("");
      setWatchInput("");
      setLabelInput("");
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Operation failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="sw-card" aria-label="Accounts manager">
      <div className="sw-card-head">
        <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          <h2 className="sw-card-title">Accounts</h2>
          <span className="sw-badge sw-badge--accent tnum">{accounts.length}</span>
        </div>
        <div style={{ display: "inline-flex", gap: 4 }}>
          <button
            type="button"
            className="sw-btn sw-btn--xs"
            onClick={() => void run(onExportBackup)}
            disabled={busy}
          >
            Backup
          </button>
          <button type="button" className="sw-btn sw-btn--xs" onClick={onClose}>
            Done
          </button>
        </div>
      </div>

      <div className="sw-list" style={{ gap: 5 }}>
        {accounts.map((acct) => {
          const isActive = acct.id === activeAccountId;
          const badge = acct.kind === "watch" ? "Watch" : acct.hasMnemonic ? "HD" : "Key";
          return (
            <div
              key={acct.id}
              className={`sw-row ${isActive ? "sw-row--highlight" : ""}`}
              style={{ gap: 6 }}
            >
              <button
                type="button"
                style={{
                  flex: 1,
                  minWidth: 0,
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  background: "none",
                  border: "none",
                  padding: 0,
                  color: "inherit",
                  textAlign: "left",
                  cursor: "pointer",
                }}
                onClick={() => void run(() => onSelect(acct.id))}
              >
                <span className={`sw-badge ${isActive ? "sw-badge--accent" : ""}`} style={{ fontSize: 9.5, flexShrink: 0 }}>
                  {badge}
                </span>
                <span className="sw-row-meta">
                  <span className="sw-row-title">{acct.label}</span>
                  <span className="sw-row-sub mono">
                    {shortAddr(acct.pubkey, 5, 4)}
                    {acct.derivationPath ? ` · ${acct.derivationPath}` : ""}
                  </span>
                </span>
              </button>
              <div style={{ display: "inline-flex", gap: 3, flexShrink: 0 }}>
                {acct.kind === "keypair" && (
                  <button
                    type="button"
                    className="sw-btn sw-btn--xs"
                    onClick={() => {
                      if (revealed?.accountId === acct.id) {
                        setRevealed(null);
                        return;
                      }
                      const sec = onRevealSecret(acct.id);
                      if (sec) setRevealed({ accountId: acct.id, ...sec });
                    }}
                  >
                    {revealed?.accountId === acct.id ? "Hide" : "Keys"}
                  </button>
                )}
                {accounts.length > 1 && (
                  <button
                    type="button"
                    className="sw-btn sw-btn--ghost sw-btn--xs"
                    title="Remove account"
                    onClick={() => void run(() => onRemove(acct.id))}
                  >
                    ×
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {revealed && (
        <div className="sw-well" style={{ gap: 6 }}>
          <div className="sw-card-head">
            <span className="sw-section-kicker">Secret Export · Keep Offline</span>
            <button type="button" className="sw-btn sw-btn--xs" onClick={() => setRevealed(null)}>
              Hide
            </button>
          </div>
          {revealed.mnemonic && (
            <div className="sw-kv" style={{ flexDirection: "column", alignItems: "stretch", gap: 4 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span className="sw-kv-k">Seed Phrase {revealed.derivationPath ? `(${revealed.derivationPath})` : ""}</span>
                <button
                  type="button"
                  className="sw-btn sw-btn--xs"
                  onClick={() => void copy(revealed.mnemonic!, "seed")}
                >
                  {copiedField === "seed" ? <CheckGlyph size={11} /> : <CopyGlyph size={11} />}
                  <span>{copiedField === "seed" ? "Copied" : "Copy"}</span>
                </button>
              </div>
              <div className="mono" style={{ fontSize: 10.5, wordBreak: "break-word", color: "var(--text)" }}>
                {revealed.mnemonic}
              </div>
            </div>
          )}
          {revealed.secretKeyB58 && (
            <div className="sw-kv" style={{ flexDirection: "column", alignItems: "stretch", gap: 4 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span className="sw-kv-k">Private Key (base58)</span>
                <button
                  type="button"
                  className="sw-btn sw-btn--xs"
                  onClick={() => void copy(revealed.secretKeyB58!, "pk")}
                >
                  {copiedField === "pk" ? <CheckGlyph size={11} /> : <CopyGlyph size={11} />}
                  <span>{copiedField === "pk" ? "Copied" : "Copy"}</span>
                </button>
              </div>
              <div className="mono" style={{ fontSize: 10, wordBreak: "break-all", color: "var(--text)" }}>
                {revealed.secretKeyB58}
              </div>
            </div>
          )}
        </div>
      )}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 5 }}>
        <button
          type="button"
          className="sw-btn sw-btn--primary sw-btn--xs"
          disabled={busy}
          onClick={() => void run(onCreateNext)}
          title={hasHdSeed ? "Derive next HD account" : "Generate new Ed25519 key"}
        >
          + {hasHdSeed ? "New HD" : "New"}
        </button>
        <button
          type="button"
          className={`sw-btn sw-btn--xs ${addMode === "seed" ? "sw-btn--accent-outline" : ""}`}
          onClick={() => {
            setAddMode(addMode === "seed" ? null : "seed");
            setErr(null);
          }}
        >
          Seed
        </button>
        <button
          type="button"
          className={`sw-btn sw-btn--xs ${addMode === "key" ? "sw-btn--accent-outline" : ""}`}
          onClick={() => {
            setAddMode(addMode === "key" ? null : "key");
            setErr(null);
          }}
        >
          Key
        </button>
        <button
          type="button"
          className={`sw-btn sw-btn--xs ${addMode === "watch" ? "sw-btn--accent-outline" : ""}`}
          onClick={() => {
            setAddMode(addMode === "watch" ? null : "watch");
            setErr(null);
          }}
        >
          Watch
        </button>
      </div>

      {addMode === "seed" && (
        <div className="sw-well" style={{ gap: 6 }}>
          <span className="sw-label">
            <span>Import Seed Phrase</span>
            <span className={`sw-badge ${seedValid ? "sw-badge--accent" : ""} mono`} style={{ fontSize: 10 }}>
              {seedValid ? `${seedWords}w valid` : seedWords > 0 ? `${seedWords}w` : "12/24w"}
            </span>
          </span>
          <textarea
            className="sw-textarea mono"
            style={{ fontSize: 11, minHeight: 58 }}
            value={seedInput}
            onChange={(e) => setSeedInput(e.target.value)}
            placeholder="word1 word2 …"
            autoComplete="off"
            spellCheck={false}
          />
          {seedPreviews.length > 0 && (
            <div className="sw-list" style={{ gap: 3 }}>
              {seedPreviews.map((row) => (
                <button
                  key={row.index}
                  type="button"
                  className={`sw-row ${seedIdx === row.index ? "sw-row--highlight" : ""}`}
                  style={{ width: "100%", cursor: "pointer", padding: "5px 7px" }}
                  onClick={() => setSeedIdx(row.index)}
                >
                  <span className="mono" style={{ fontSize: 11 }}>#{row.index} · {shortAddr(row.pubkey, 5, 5)}</span>
                  <span className="sw-row-sub mono" style={{ fontSize: 9.5 }}>{row.path}</span>
                </button>
              ))}
            </div>
          )}
          <input
            type="text"
            className="sw-input"
            style={{ padding: "6px 9px", fontSize: 11.5 }}
            value={labelInput}
            onChange={(e) => setLabelInput(e.target.value)}
            placeholder="Label (optional)"
          />
          <input
            type="password"
            className="sw-input"
            style={{ padding: "6px 9px", fontSize: 11.5 }}
            value={seedPass}
            onChange={(e) => setSeedPass(e.target.value)}
            placeholder="Optional BIP-39 passphrase"
            autoComplete="off"
          />
          <button
            type="button"
            className="sw-btn sw-btn--primary sw-btn--sm sw-btn--full"
            disabled={busy || !seedValid}
            onClick={() => void run(() => onAddSeed(seedInput, seedIdx, seedPass, labelInput || undefined))}
          >
            Add Seed Wallet
          </button>
        </div>
      )}

      {addMode === "key" && (
        <div className="sw-well" style={{ gap: 6 }}>
          <span className="sw-section-kicker">Import Private Key (base58 / JSON)</span>
          <textarea
            className="sw-textarea mono"
            style={{ fontSize: 11, minHeight: 52 }}
            value={keyInput}
            onChange={(e) => setKeyInput(e.target.value)}
            placeholder="Paste Ed25519 secret key…"
            autoComplete="off"
            spellCheck={false}
          />
          <input
            type="text"
            className="sw-input"
            style={{ padding: "6px 9px", fontSize: 11.5 }}
            value={labelInput}
            onChange={(e) => setLabelInput(e.target.value)}
            placeholder="Label (optional)"
          />
          <button
            type="button"
            className="sw-btn sw-btn--primary sw-btn--sm sw-btn--full"
            disabled={busy || !keyInput.trim()}
            onClick={() => void run(() => onAddKey(keyInput.trim(), labelInput || undefined))}
          >
            Add Private Key
          </button>
        </div>
      )}

      {addMode === "watch" && (
        <div className="sw-well" style={{ gap: 6 }}>
          <span className="sw-section-kicker">Add Watch-Only Address</span>
          <input
            type="text"
            className="sw-input mono"
            style={{ padding: "7px 9px", fontSize: 11.5 }}
            value={watchInput}
            onChange={(e) => setWatchInput(e.target.value)}
            placeholder="Solana public key…"
            autoComplete="off"
            spellCheck={false}
          />
          <input
            type="text"
            className="sw-input"
            style={{ padding: "6px 9px", fontSize: 11.5 }}
            value={labelInput}
            onChange={(e) => setLabelInput(e.target.value)}
            placeholder="Label (optional)"
          />
          <button
            type="button"
            className="sw-btn sw-btn--primary sw-btn--sm sw-btn--full"
            disabled={busy || watchInput.trim().length < 32}
            onClick={() => void run(() => onAddWatch(watchInput.trim(), labelInput || undefined))}
          >
            Add Watch Address
          </button>
        </div>
      )}

      {err && <div className="sw-alert sw-alert--danger">{err}</div>}
    </section>
  );
}
