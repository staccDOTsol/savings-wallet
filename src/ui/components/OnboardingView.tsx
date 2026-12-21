import { useEffect, useState } from "react";
import {
  countSeedWords,
  derivePreviewAccountsFromMnemonic,
  generateSeedPhrase,
  isValidSeedPhrase,
} from "../../core/mnemonic.ts";
import { shortAddr } from "../constants.ts";
import { CheckGlyph, CopyGlyph, RefreshGlyph, ShieldGlyph } from "./Icons.tsx";

type OnboardTab = "create" | "seed" | "import" | "watch";

interface OnboardingViewProps {
  vaultExists: boolean;
  busy?: boolean;
  error?: string | null;
  onUnlock: (password: string) => Promise<void>;
  onCreateVault: (password: string, mnemonic?: string) => Promise<void>;
  onImportSeedPhrase: (
    phrase: string,
    password: string,
    accountIndex: number,
    passphrase?: string,
  ) => Promise<void>;
  onImportSecretKey: (secretKeyInput: string, password: string) => Promise<void>;
  onImportWatchOnly: (pubkey: string) => Promise<void>;
  onResetVault?: () => void;
}

export function OnboardingView({
  vaultExists,
  busy = false,
  error = null,
  onUnlock,
  onCreateVault,
  onImportSeedPhrase,
  onImportSecretKey,
  onImportWatchOnly,
  onResetVault,
}: OnboardingViewProps) {
  const [tab, setTab] = useState<OnboardTab>("create");
  const [password, setPassword] = useState("");
  const [confirmPw, setConfirmPw] = useState("");
  const [newPhrase, setNewPhrase] = useState(() => generateSeedPhrase(128));
  const [phraseRevealed, setPhraseRevealed] = useState(false);
  const [phraseCopied, setPhraseCopied] = useState(false);
  const [seedInput, setSeedInput] = useState("");
  const [seedIndex, setSeedIndex] = useState(0);
  const [seedPassphrase, setSeedPassphrase] = useState("");
  const [showPassphrase, setShowPassphrase] = useState(false);
  const [seedPreviews, setSeedPreviews] = useState<Array<{ index: number; path: string; pubkey: string }>>([]);
  const [secretInput, setSecretInput] = useState("");
  const [watchAddr, setWatchAddr] = useState("");
  const [localErr, setLocalErr] = useState<string | null>(null);

  const displayedError = localErr ?? error;
  const seedWordCount = countSeedWords(seedInput);
  const seedValid = isValidSeedPhrase(seedInput);

  useEffect(() => {
    if (vaultExists || tab !== "seed" || !seedValid) {
      setSeedPreviews([]);
      return;
    }
    let alive = true;
    void derivePreviewAccountsFromMnemonic(seedInput, 3, seedPassphrase).then((rows) => {
      if (alive) setSeedPreviews(rows);
    });
    return () => {
      alive = false;
    };
  }, [vaultExists, tab, seedInput, seedPassphrase, seedValid]);

  async function copyNewPhrase() {
    try {
      await navigator.clipboard.writeText(newPhrase);
      setPhraseCopied(true);
      setTimeout(() => setPhraseCopied(false), 1500);
    } catch {
      // ignore clipboard errors
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLocalErr(null);

    if (vaultExists) {
      if (!password) {
        setLocalErr("Enter your vault password.");
        return;
      }
      await onUnlock(password);
      return;
    }

    if (tab === "create") {
      if (password.length < 8) {
        setLocalErr("Password must be at least 8 characters.");
        return;
      }
      if (password !== confirmPw) {
        setLocalErr("Passwords do not match.");
        return;
      }
      await onCreateVault(password, newPhrase);
      return;
    }

    if (tab === "seed") {
      if (!seedValid) {
        setLocalErr("Enter a valid 12 or 24-word BIP-39 recovery phrase.");
        return;
      }
      if (password.length < 8) {
        setLocalErr("Password must be at least 8 characters.");
        return;
      }
      await onImportSeedPhrase(seedInput, password, seedIndex, seedPassphrase);
      return;
    }

    if (tab === "import") {
      if (!secretInput.trim()) {
        setLocalErr("Paste a base58 or JSON byte-array secret key.");
        return;
      }
      if (password.length < 8) {
        setLocalErr("Password must be at least 8 characters.");
        return;
      }
      await onImportSecretKey(secretInput.trim(), password);
      return;
    }

    if (!watchAddr.trim() || watchAddr.trim().length < 32) {
      setLocalErr("Enter a valid Solana public key.");
      return;
    }
    await onImportWatchOnly(watchAddr.trim());
  }

  return (
    <section className="sw-card" aria-label={vaultExists ? "Unlock wallet" : "Create wallet"}>
      <div className="sw-hero-lock">
        <span className="sw-custody-strip mono">
          <span className="sw-dot" />
          <span>Custody: Swig (swigypWH…) · Local AES-256-GCM</span>
        </span>
        <h1 className="sw-title-lg">
          {vaultExists ? "Unlock Wallet" : "Smart Solana Wallet"}
        </h1>
        <p className="sw-sub">
          {vaultExists
            ? "Decrypt local vault with PBKDF2-SHA256 (600k)."
            : "Native TransactionV1 (0x81), spend caps, and pre-sign deltas."}
        </p>
      </div>

      {!vaultExists && (
        <div className="sw-seg" role="tablist" aria-label="Setup method" style={{ gridTemplateColumns: "repeat(4, 1fr)" }}>
          {(
            [
              ["create", "Create"],
              ["seed", "Seed"],
              ["import", "Key"],
              ["watch", "Watch"],
            ] as Array<[OnboardTab, string]>
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              className={`sw-seg-btn ${tab === id ? "sw-seg-btn--active" : ""}`}
              onClick={() => {
                setTab(id);
                setLocalErr(null);
              }}
            >
              {label}
            </button>
          ))}
        </div>
      )}

      <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        {!vaultExists && tab === "create" && (
          <div className="sw-well" style={{ gap: 8 }}>
            <div className="sw-card-head">
              <span className="sw-section-kicker">12-Word Recovery Phrase</span>
              <div style={{ display: "inline-flex", gap: 4 }}>
                <button
                  type="button"
                  className="sw-btn sw-btn--xs"
                  onClick={() => setPhraseRevealed((v) => !v)}
                >
                  {phraseRevealed ? "Hide" : "Reveal"}
                </button>
                <button
                  type="button"
                  className="sw-btn sw-btn--xs"
                  onClick={() => void copyNewPhrase()}
                >
                  {phraseCopied ? <CheckGlyph size={11} /> : <CopyGlyph size={11} />}
                  <span>{phraseCopied ? "Copied" : "Copy"}</span>
                </button>
                <button
                  type="button"
                  className="sw-btn sw-btn--xs"
                  onClick={() => {
                    setNewPhrase(generateSeedPhrase(128));
                    setPhraseCopied(false);
                  }}
                  title="Generate a new 12-word phrase"
                  aria-label="Regenerate seed phrase"
                >
                  <RefreshGlyph size={11} />
                </button>
              </div>
            </div>
            <div
              className="mono"
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(3, 1fr)",
                gap: 4,
                fontSize: 10.5,
                filter: phraseRevealed ? "none" : "blur(4px)",
                userSelect: phraseRevealed ? "text" : "none",
              }}
            >
              {newPhrase.split(" ").map((word, i) => (
                <div
                  key={`${i}-${word}`}
                  style={{
                    padding: "4px 6px",
                    borderRadius: 6,
                    border: "1px solid var(--line)",
                    background: "var(--surface)",
                  }}
                >
                  <span style={{ color: "var(--text-dim)", marginRight: 4 }}>{i + 1}.</span>
                  {word}
                </div>
              ))}
            </div>
          </div>
        )}

        {!vaultExists && tab === "seed" && (
          <div className="sw-field" style={{ gap: 8 }}>
            <label className="sw-field">
              <span className="sw-label">
                <span>Recovery Phrase</span>
                <span className={`sw-badge ${seedValid ? "sw-badge--accent" : ""} mono`} style={{ padding: "1px 6px", fontSize: 10 }}>
                  {seedValid ? `${seedWordCount}w valid` : seedWordCount > 0 ? `${seedWordCount}w` : "12 / 24 words"}
                </span>
              </span>
              <textarea
                className="sw-textarea mono"
                style={{ fontSize: 11.5, minHeight: 68 }}
                value={seedInput}
                onChange={(e) => setSeedInput(e.target.value)}
                placeholder="word1 word2 word3 …"
                autoComplete="off"
                spellCheck={false}
              />
            </label>

            {seedPreviews.length > 0 && (
              <div className="sw-list" style={{ gap: 4 }}>
                {seedPreviews.map((row) => (
                  <button
                    key={row.index}
                    type="button"
                    className={`sw-row ${seedIndex === row.index ? "sw-row--highlight" : ""}`}
                    style={{ width: "100%", textAlign: "left", cursor: "pointer", padding: "6px 8px" }}
                    onClick={() => setSeedIndex(row.index)}
                  >
                    <div className="sw-row-left">
                      <span className="sw-badge mono" style={{ fontSize: 9.5 }}>#{row.index}</span>
                      <span className="mono" style={{ fontSize: 11.5 }}>{shortAddr(row.pubkey, 6, 6)}</span>
                    </div>
                    <span className="sw-row-sub mono" style={{ fontSize: 10 }}>{row.path}</span>
                  </button>
                ))}
              </div>
            )}

            <button
              type="button"
              className="sw-btn sw-btn--ghost sw-btn--xs"
              style={{ alignSelf: "flex-start" }}
              onClick={() => setShowPassphrase((v) => !v)}
            >
              {showPassphrase ? "Hide BIP-39 passphrase" : "+ Optional passphrase"}
            </button>
            {showPassphrase && (
              <input
                type="password"
                className="sw-input"
                style={{ fontSize: 12, padding: "8px 10px" }}
                value={seedPassphrase}
                onChange={(e) => setSeedPassphrase(e.target.value)}
                placeholder="Optional BIP-39 passphrase (not stored)"
                autoComplete="off"
              />
            )}
          </div>
        )}

        {!vaultExists && tab === "import" && (
          <label className="sw-field">
            <span className="sw-label">
              <span>Secret Key</span>
              <span className="mono">base58 / JSON</span>
            </span>
            <textarea
              className="sw-textarea mono"
              style={{ fontSize: 11.5 }}
              value={secretInput}
              onChange={(e) => setSecretInput(e.target.value)}
              placeholder="Paste Ed25519 secret key…"
              autoComplete="off"
              spellCheck={false}
            />
          </label>
        )}

        {!vaultExists && tab === "watch" && (
          <label className="sw-field">
            <span className="sw-label">
              <span>Solana Address</span>
              <span>Read-only</span>
            </span>
            <input
              type="text"
              className="sw-input mono"
              style={{ fontSize: 12 }}
              value={watchAddr}
              onChange={(e) => setWatchAddr(e.target.value)}
              placeholder="e.g. 331nEBz4…Mth"
              autoComplete="off"
              spellCheck={false}
            />
          </label>
        )}

        {(vaultExists || tab !== "watch") && (
          <label className="sw-field">
            <span className="sw-label">
              <span>Password</span>
              <span className="mono">AES-256-GCM</span>
            </span>
            <input
              type="password"
              className="sw-input"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={vaultExists ? "Vault password" : "Min 8 characters"}
              autoComplete={vaultExists ? "current-password" : "new-password"}
              autoFocus={vaultExists}
            />
          </label>
        )}

        {!vaultExists && tab === "create" && (
          <label className="sw-field">
            <span className="sw-label">
              <span>Confirm Password</span>
            </span>
            <input
              type="password"
              className="sw-input"
              value={confirmPw}
              onChange={(e) => setConfirmPw(e.target.value)}
              placeholder="Repeat password"
              autoComplete="new-password"
            />
          </label>
        )}

        {displayedError && <div className="sw-alert sw-alert--danger">{displayedError}</div>}

        <button
          type="submit"
          className="sw-btn sw-btn--primary sw-btn--full"
          disabled={busy}
        >
          <ShieldGlyph size={15} />
          <span>
            {busy
              ? "Working…"
              : vaultExists
                ? "Unlock Vault"
                : tab === "create"
                  ? "Create Encrypted Vault"
                  : tab === "seed"
                    ? "Import Seed & Encrypt"
                    : tab === "import"
                      ? "Import & Encrypt Key"
                      : "Open Watch-Only Wallet"}
          </span>
        </button>
        {!vaultExists && tab !== "watch" && (
          <div className="sw-row-sub" style={{ textAlign: "center", fontSize: 10.5 }}>
            m/44'/501'/0'/0' · Auto-deploys Swig PDA (~0.0035 SOL rent)
          </div>
        )}
      </form>

      {vaultExists && onResetVault && (
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <span className="sw-row-sub">Keys never leave this device.</span>
          <button
            type="button"
            className="sw-btn sw-btn--ghost sw-btn--xs"
            onClick={onResetVault}
          >
            Reset vault
          </button>
        </div>
      )}
    </section>
  );
}
