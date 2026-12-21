import { useState } from "react";
import { ShieldGlyph } from "./Icons.tsx";

type OnboardTab = "create" | "import" | "watch";

interface OnboardingViewProps {
  vaultExists: boolean;
  busy?: boolean;
  error?: string | null;
  onUnlock: (password: string) => Promise<void>;
  onCreateVault: (password: string) => Promise<void>;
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
  onImportSecretKey,
  onImportWatchOnly,
  onResetVault,
}: OnboardingViewProps) {
  const [tab, setTab] = useState<OnboardTab>("create");
  const [password, setPassword] = useState("");
  const [confirmPw, setConfirmPw] = useState("");
  const [secretInput, setSecretInput] = useState("");
  const [watchAddr, setWatchAddr] = useState("");
  const [localErr, setLocalErr] = useState<string | null>(null);

  const displayedError = localErr ?? error;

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
      await onCreateVault(password);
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
        <div className="sw-seg" role="tablist" aria-label="Setup method">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "create"}
            className={`sw-seg-btn ${tab === "create" ? "sw-seg-btn--active" : ""}`}
            onClick={() => {
              setTab("create");
              setLocalErr(null);
            }}
          >
            Create
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "import"}
            className={`sw-seg-btn ${tab === "import" ? "sw-seg-btn--active" : ""}`}
            onClick={() => {
              setTab("import");
              setLocalErr(null);
            }}
          >
            Import Key
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "watch"}
            className={`sw-seg-btn ${tab === "watch" ? "sw-seg-btn--active" : ""}`}
            onClick={() => {
              setTab("watch");
              setLocalErr(null);
            }}
          >
            Watch Only
          </button>
        </div>
      )}

      <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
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
              autoFocus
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
                  : tab === "import"
                    ? "Import & Encrypt Key"
                    : "Open Watch-Only Wallet"}
          </span>
        </button>
        {!vaultExists && tab !== "watch" && (
          <div className="sw-row-sub" style={{ textAlign: "center", fontSize: 10.5 }}>
            Auto-deploys Swig PDA · ~0.0035 SOL rent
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
