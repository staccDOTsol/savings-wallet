import type { AutoApproveState } from "../hooks/useAutoApprove.ts";
import type { EnginesConfig, MatrixConfig, ModulesConfig } from "../types.ts";

interface ModulesDrawerProps {
  matrix: MatrixConfig;
  activeCount: number;
  rpcUrl: string;
  autoApprove?: AutoApproveState;
  caLinksEnabled?: boolean;
  caLinksBusy?: boolean;
  caLinksError?: string;
  onToggleCaLinks?: (enabled: boolean) => void;
  onToggleEngine: (key: keyof EnginesConfig) => void;
  onToggleModule: (key: keyof ModulesConfig) => void;
  onToggleGlobalAutoApprove?: (enabled: boolean) => void;
  onRevokeAutoApproveOrigin?: (origin: string) => void;
  onRevokeAllAutoApprove?: () => void;
  onReset: () => void;
  onClose: () => void;
  onRpcChange?: (nextUrl: string) => void;
}

const ENGINE_ITEMS: Array<{ key: keyof EnginesConfig; title: string; sub: string }> = [
  { key: "swig", title: "Swig", sub: "swigypWH… read/write" },
  { key: "squads", title: "Squads", sub: "SMRTzfY6… inspector" },
];

const MODULE_ITEMS: Array<{ key: keyof ModulesConfig; title: string; sub: string }> = [
  { key: "txSim", title: "Tx v1 Sim", sub: "0x81 deltas + checks" },
  { key: "autoSave", title: "Auto-Save", sub: "0.45% IN/OUT lock" },
  { key: "rulePresets", title: "Rule Presets", sub: "1-tap Swig policies" },
  { key: "swapLock", title: "Swap & Lock", sub: "jup.lping.fun 0x81" },
  { key: "gobbler", title: "LP Gobbler", sub: "DAMM v2 preview" },
];

export function ModulesDrawer({
  matrix,
  activeCount,
  rpcUrl,
  autoApprove,
  caLinksEnabled = false,
  caLinksBusy,
  caLinksError,
  onToggleCaLinks,
  onToggleEngine,
  onToggleModule,
  onToggleGlobalAutoApprove,
  onRevokeAutoApproveOrigin,
  onRevokeAllAutoApprove,
  onReset,
  onClose,
  onRpcChange,
}: ModulesDrawerProps) {
  return (
    <section className="sw-card" aria-label="Composable modules matrix">
      <div className="sw-card-head">
        <div style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
          <h2 className="sw-card-title">Modules</h2>
          <span className="sw-badge sw-badge--accent tnum">{activeCount}/7 ON</span>
        </div>
        <div style={{ display: "inline-flex", gap: 4 }}>
          <button type="button" className="sw-btn sw-btn--xs" onClick={onReset}>
            Defaults
          </button>
          <button type="button" className="sw-btn sw-btn--xs" onClick={onClose}>
            Done
          </button>
        </div>
      </div>

      <span className="sw-section-kicker">Policy Engines</span>
      <div className="sw-matrix-grid">
        {ENGINE_ITEMS.map((item) => {
          const on = matrix.engines[item.key];
          return (
            <button
              key={item.key}
              type="button"
              role="switch"
              aria-checked={on}
              className={`sw-toggle-tile ${on ? "sw-toggle-tile--on" : ""}`}
              onClick={() => onToggleEngine(item.key)}
            >
              <span className="sw-toggle-meta">
                <span className="sw-toggle-name">{item.title}</span>
                <span className="sw-toggle-sub mono">{item.sub}</span>
              </span>
              <span className={`sw-switch ${on ? "sw-switch--on" : ""}`} aria-hidden="true" />
            </button>
          );
        })}
      </div>

      <span className="sw-section-kicker">Feature Modules</span>
      <div className="sw-matrix-grid">
        {MODULE_ITEMS.map((item) => {
          const on = matrix.modules[item.key];
          return (
            <button
              key={item.key}
              type="button"
              role="switch"
              aria-checked={on}
              className={`sw-toggle-tile ${on ? "sw-toggle-tile--on" : ""}`}
              onClick={() => onToggleModule(item.key)}
            >
              <span className="sw-toggle-meta">
                <span className="sw-toggle-name">{item.title}</span>
                <span className="sw-toggle-sub">{item.sub}</span>
              </span>
              <span className={`sw-switch ${on ? "sw-switch--on" : ""}`} aria-hidden="true" />
            </button>
          );
        })}
      </div>

      {onToggleCaLinks && (
        <div className="sw-field" style={{ gap: 6 }}>
          <span className="sw-section-kicker">Browser Overlay</span>
          <button
            type="button"
            role="switch"
            aria-checked={caLinksEnabled}
            aria-describedby="ca-links-disclosure"
            disabled={caLinksBusy}
            className={`sw-toggle-tile ${caLinksEnabled ? "sw-toggle-tile--on" : ""}`}
            style={{ width: "100%" }}
            onClick={() => onToggleCaLinks(!caLinksEnabled)}
          >
            <span className="sw-toggle-meta">
              <span className="sw-toggle-name">CA Links & Hover Charts</span>
              <span className="sw-toggle-sub" role="status">{caLinksBusy ? "Updating…" : caLinksEnabled ? "On" : "Off"}</span>
            </span>
            <span className={`sw-switch ${caLinksEnabled ? "sw-switch--on" : ""}`} aria-hidden="true" />
          </button>
          <span id="ca-links-disclosure" style={{ fontSize: 12, lineHeight: 1.4 }}>
            Adds token links and opens charts for X cashtags. Automatically sends possible Solana addresses
            and tickers from pages you visit to RPC and market data services.
          </span>
          {caLinksError && <span role="alert" style={{ color: "var(--danger)", fontSize: 12 }}>{caLinksError}</span>}
        </div>
      )}

      {onRpcChange && (
        <label className="sw-field">
          <span className="sw-label">
            <span>RPC Endpoint</span>
            <span className="mono" style={{ fontSize: 10.5 }}>mainnet</span>
          </span>
          <input
            type="url"
            className="sw-input mono"
            style={{ fontSize: 11.5, padding: "8px 10px" }}
            value={rpcUrl}
            onChange={(e) => onRpcChange(e.target.value)}
            placeholder="https://jup.lping.fun/api/rpc"
          />
          {rpcUrl && !/^https?:\/\//i.test(rpcUrl) && (
            <span style={{ fontSize: 11, color: "var(--danger)" }}>
              Invalid URL scheme — using default mainnet RPC.
            </span>
          )}
        </label>
      )}

      {autoApprove && onToggleGlobalAutoApprove && (
        <div className="sw-field" style={{ gap: 6 }}>
          <div className="sw-card-head">
            <span className="sw-section-kicker">Auto-Approve</span>
            {(autoApprove.globalEnabled || Object.keys(autoApprove.origins).length > 0) &&
              onRevokeAllAutoApprove && (
                <button
                  type="button"
                  className="sw-btn sw-btn--danger sw-btn--xs"
                  onClick={onRevokeAllAutoApprove}
                >
                  Revoke All
                </button>
              )}
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={autoApprove.globalEnabled}
            className={`sw-toggle-tile ${autoApprove.globalEnabled ? "sw-toggle-tile--on" : ""}`}
            style={{ width: "100%" }}
            onClick={() => onToggleGlobalAutoApprove(!autoApprove.globalEnabled)}
          >
            <span className="sw-toggle-meta">
              <span className="sw-toggle-name">Global Auto-Approve</span>
              <span className="sw-toggle-sub">Skips popup when sim passes, 0 warnings, ≤ cap</span>
            </span>
            <span className={`sw-switch ${autoApprove.globalEnabled ? "sw-switch--on" : ""}`} aria-hidden="true" />
          </button>
          {Object.keys(autoApprove.origins).length > 0 && (
            <div className="sw-chip-row">
              {Object.keys(autoApprove.origins).map((orig) => (
                <button
                  key={orig}
                  type="button"
                  className="sw-chip sw-chip--accent mono"
                  onClick={() => onRevokeAutoApproveOrigin?.(orig)}
                  title={`Revoke auto-approve on ${orig}`}
                >
                  <span>{orig.replace(/^https?:\/\//, "")}</span>
                  <span>×</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
