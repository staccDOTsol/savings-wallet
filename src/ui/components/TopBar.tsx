import { ECOSYSTEM_LINKS } from "../constants.ts";
import type { WalletMode } from "../types.ts";
import { LockGlyph, SlidersGlyph, WalletGlyph } from "./Icons.tsx";

interface TopBarProps {
  mode: WalletMode;
  unlocked: boolean;
  modulesOpen: boolean;
  onToggleModules: () => void;
  onLock?: () => void;
  onResetBrand?: () => void;
}

export function TopBar({
  mode,
  unlocked,
  modulesOpen,
  onToggleModules,
  onLock,
  onResetBrand,
}: TopBarProps) {
  return (
    <header className={`sw-top ${mode === "popup" ? "sw-top--popup" : ""}`}>
      <button
        type="button"
        onClick={onResetBrand}
        className="sw-brand"
        style={{ background: "none", border: "none", padding: 0 }}
        aria-label="Savings Wallet home"
      >
        <span className="sw-brand-mark" style={{ color: "var(--accent)" }}>
          <WalletGlyph size={14} />
        </span>
        <span>
          Savings <span className="sw-brand-sub">Wallet</span>
        </span>
      </button>

      {mode === "pwa" && (
        <nav className="sw-eco-nav" aria-label="lping ecosystem">
          {ECOSYSTEM_LINKS.map((item) => (
            <a
              key={item.id}
              href={item.href}
              className={`sw-eco-link ${item.id === "wallet" ? "sw-eco-link--active" : ""}`}
              aria-current={item.id === "wallet" ? "page" : undefined}
            >
              {item.label}
            </a>
          ))}
        </nav>
      )}

      <div className="sw-top-right">
        <button
          type="button"
          className={`sw-icon-btn ${modulesOpen ? "sw-icon-btn--active" : ""}`}
          onClick={onToggleModules}
          title="Modules matrix"
          aria-label="Toggle modules matrix"
          aria-expanded={modulesOpen}
        >
          <SlidersGlyph size={14} />
        </button>
        {unlocked && onLock && (
          <button
            type="button"
            className="sw-icon-btn"
            onClick={onLock}
            title="Lock vault"
            aria-label="Lock vault"
          >
            <LockGlyph size={13} />
          </button>
        )}
      </div>
    </header>
  );
}
