import { useMemo, useState } from "react";
import {
  DEFAULT_TOR_CONFIG,
  onionHttpUrl,
  resolveDomainToOnion,
  solanaToOnion,
  type TorConfig,
} from "../../core/ouija.ts";
import { shortAddr } from "../constants.ts";
import type { TorUiConfig } from "../hooks/useTorConfig.ts";
import { CheckGlyph, CopyGlyph, ExternalGlyph } from "./Icons.tsx";

interface OuijaPanelProps {
  walletAddress?: string;
  rpcUrl: string;
  tor: TorUiConfig;
  onToggleTor: (enabled: boolean) => void;
  onToggleTor2web: (enabled: boolean) => void;
  compact?: boolean;
}

interface ResolvedState {
  domain: string;
  owner: string;
  onion: string;
  source: string;
}

function CopyTextChip({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <button
      type="button"
      className="sw-chip mono"
      onClick={() => void handleCopy()}
      style={{
        cursor: "pointer",
        color: copied ? "var(--accent-hi)" : "var(--text)",
        borderColor: copied ? "var(--accent-line)" : "var(--line-hi)",
        padding: "2px 7px",
        fontSize: 10.5,
      }}
      title={`Copy ${value}`}
    >
      <span>{label}</span>
      {copied ? <CheckGlyph size={10} /> : <CopyGlyph size={10} />}
    </button>
  );
}

export function OuijaPanel({
  walletAddress,
  rpcUrl,
  tor,
  onToggleTor,
  onToggleTor2web,
  compact = false,
}: OuijaPanelProps) {
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [resolved, setResolved] = useState<ResolvedState | null>(null);
  const [installOpen, setInstallOpen] = useState(false);
  const [copiedSelf, setCopiedSelf] = useState(false);

  const selfOnion = useMemo(() => {
    if (!walletAddress) return null;
    try {
      return solanaToOnion(walletAddress);
    } catch {
      return null;
    }
  }, [walletAddress]);

  const torCfg: TorConfig = useMemo(
    () => ({
      ...DEFAULT_TOR_CONFIG,
      enabled: tor.enabled,
      tor2webFallback: tor.tor2webFallback,
      socksProxyHint: tor.socksProxyHint,
      gateways: [tor.gateway, "onion.ws", "onion.pet", "onion.ly"],
    }),
    [tor],
  );

  const handleResolve = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) return;
    setBusy(true);
    setErr(null);
    try {
      const res = await resolveDomainToOnion(trimmed, rpcUrl);
      setResolved(res);
    } catch (error) {
      setResolved(null);
      setErr(error instanceof Error ? error.message : "Resolution failed");
    } finally {
      setBusy(false);
    }
  };

  const handleCopySelf = async () => {
    if (!selfOnion) return;
    try {
      await navigator.clipboard.writeText(selfOnion);
      setCopiedSelf(true);
      setTimeout(() => setCopiedSelf(false), 1200);
    } catch {
      // ignore
    }
  };

  const resolvedOpenUrl = resolved ? onionHttpUrl(resolved.onion, torCfg) : null;

  return (
    <section
      className={compact ? "sw-well" : "sw-card"}
      aria-label="Ouija .stacc and Tor v3 identity"
      style={{ gap: compact ? 8 : 10 }}
    >
      <div className="sw-card-head">
        <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <h2 className="sw-card-title">Ouija · .stacc · Tor</h2>
          <span className="sw-badge mono" style={{ fontSize: 10 }}>
            v3 .onion
          </span>
        </div>
        <button
          type="button"
          className="sw-chip"
          style={{
            cursor: "pointer",
            color: installOpen ? "var(--accent-hi)" : "var(--text-sec)",
            borderColor: installOpen ? "var(--accent-line)" : "var(--line)",
          }}
          onClick={() => setInstallOpen((v) => !v)}
        >
          {installOpen ? "Hide Tor" : "Install Tor"}
        </button>
      </div>

      {selfOnion && walletAddress && (
        <div className="sw-well" style={{ padding: "8px 10px", gap: 4 }}>
          <div className="sw-kv">
            <span className="sw-kv-k">Solana</span>
            <span className="sw-kv-v mono">{shortAddr(walletAddress, 6, 4)}</span>
          </div>
          <div className="sw-kv">
            <span className="sw-kv-k">Tor v3</span>
            <button
              type="button"
              onClick={() => void handleCopySelf()}
              className="mono"
              style={{
                background: "none",
                border: "none",
                padding: 0,
                fontSize: 11,
                fontWeight: 600,
                color: copiedSelf ? "var(--accent-hi)" : "var(--text)",
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
              }}
              title={selfOnion}
            >
              <span>{`${selfOnion.slice(0, 10)}…${selfOnion.slice(-10)}`}</span>
              {copiedSelf ? <CheckGlyph size={10} /> : <CopyGlyph size={10} />}
            </button>
          </div>
        </div>
      )}

      <form onSubmit={(e) => void handleResolve(e)} style={{ display: "flex", gap: 6 }}>
        <input
          type="text"
          className="sw-input mono"
          style={{ padding: "7px 10px", fontSize: 11.5 }}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="name (defaults to .stacc), .sol, or .onion"
          aria-label="Resolve .stacc, .sol, or .onion"
          spellCheck={false}
          autoComplete="off"
        />
        <button
          type="submit"
          className="sw-btn sw-btn--sm sw-btn--accent-outline"
          style={{ height: 34, flexShrink: 0 }}
          disabled={busy || !query.trim()}
        >
          {busy ? "…" : "Resolve"}
        </button>
      </form>

      {err && (
        <div className="sw-alert sw-alert--danger" style={{ padding: "6px 9px", fontSize: 11.5 }}>
          {err}
        </div>
      )}

      {resolved && (
        <div className="sw-well sw-well--accent" style={{ padding: "9px 10px", gap: 5 }}>
          <div className="sw-kv">
            <span className="sw-kv-k mono">{resolved.domain}</span>
            <span className="sw-badge sw-badge--accent" style={{ padding: "1px 6px", fontSize: 9.5 }}>
              {resolved.source}
            </span>
          </div>
          <div className="sw-kv">
            <span className="sw-kv-k">Owner</span>
            <CopyTextChip label={shortAddr(resolved.owner, 6, 4)} value={resolved.owner} />
          </div>
          <div className="sw-kv">
            <span className="sw-kv-k">.onion</span>
            <CopyTextChip
              label={`${resolved.onion.slice(0, 10)}…${resolved.onion.slice(-10)}`}
              value={resolved.onion}
            />
          </div>
          {(tor.enabled || tor.tor2webFallback) && resolvedOpenUrl && (
            <a
              href={resolvedOpenUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="sw-btn sw-btn--xs sw-btn--accent-outline sw-btn--full"
            >
              <span>{tor.enabled ? "Open .onion (Tor)" : `Open via ${tor.gateway}`}</span>
              <ExternalGlyph size={10} />
            </a>
          )}
        </div>
      )}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 6 }}>
        <button
          type="button"
          role="switch"
          aria-checked={tor.enabled}
          className={`sw-toggle-tile ${tor.enabled ? "sw-toggle-tile--on" : ""}`}
          style={{ padding: "7px 9px" }}
          onClick={() => onToggleTor(!tor.enabled)}
        >
          <span className="sw-toggle-meta">
            <span className="sw-toggle-name" style={{ fontSize: 11.5 }}>Enable Tor</span>
            <span className="sw-toggle-sub mono" style={{ fontSize: 9.5 }}>socks5h :9050</span>
          </span>
          <span className={`sw-switch ${tor.enabled ? "sw-switch--on" : ""}`} aria-hidden="true" />
        </button>

        <button
          type="button"
          role="switch"
          aria-checked={tor.tor2webFallback}
          className={`sw-toggle-tile ${tor.tor2webFallback ? "sw-toggle-tile--on" : ""}`}
          style={{ padding: "7px 9px" }}
          onClick={() => onToggleTor2web(!tor.tor2webFallback)}
        >
          <span className="sw-toggle-meta">
            <span className="sw-toggle-name" style={{ fontSize: 11.5 }}>tor2web</span>
            <span className="sw-toggle-sub" style={{ fontSize: 9.5 }}>Gateway fallback</span>
          </span>
          <span
            className={`sw-switch ${tor.tor2webFallback ? "sw-switch--on" : ""}`}
            aria-hidden="true"
          />
        </button>
      </div>

      {tor.tor2webFallback ? (
        <div className="sw-alert sw-alert--danger" style={{ padding: "6px 9px", fontSize: 11 }}>
          Exposes request to gateway — off for true anonymity.
        </div>
      ) : (
        <div className="sw-row-sub" style={{ whiteSpace: "normal", fontSize: 10.5 }}>
          Native <span className="mono">.onion</span> requires Tor Browser, Brave Private+Tor, or local <span className="mono">tor</span> daemon.
        </div>
      )}

      {installOpen && (
        <div className="sw-well" style={{ padding: "8px 10px", gap: 6 }}>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
            <CopyTextChip label="brew install tor && tor" value="brew install tor && tor" />
            <CopyTextChip label="sudo apt install tor" value="sudo apt install tor" />
          </div>
          <div style={{ display: "flex", gap: 10, fontSize: 11 }}>
            <a href="https://www.torproject.org/download/" target="_blank" rel="noreferrer" style={{ color: "var(--accent-hi)" }}>
              Tor Browser ↗
            </a>
            <a href="https://brave.com/features/tor/" target="_blank" rel="noreferrer" style={{ color: "var(--accent-hi)" }}>
              Brave Tor ↗
            </a>
          </div>
        </div>
      )}
    </section>
  );
}
