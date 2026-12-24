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

function DockGlyph({ docked }: { docked: boolean }) {
  return (
    <svg
      width={13}
      height={13}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="3" y="4" width="18" height="16" rx="2.5" />
      {docked ? (
        <path d="M14 4v16M9 12h2M11 12l-2-2M11 12l-2 2" />
      ) : (
        <path d="M15 4v16M7 12h5M12 12l-2-2M12 12l-2 2" />
      )}
    </svg>
  );
}

export function TopBar({
  mode,
  unlocked,
  modulesOpen,
  onToggleModules,
  onLock,
  onResetBrand,
}: TopBarProps) {
  const params = typeof window !== "undefined" ? new URLSearchParams(window.location.search) : null;
  const isSidePanel = params?.get("view") === "sidepanel";
  const isApproval = Boolean(params?.get("approval"));
  const partyActive = mode === "pwa" && typeof location !== "undefined" && location.pathname === "/extraction-party";

  const handleToggleDock = async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const extApi: any = (globalThis as any).browser ?? (globalThis as any).chrome;
    if (!extApi?.runtime?.getURL) return;
    try {
      if (isSidePanel) {
        await extApi.windows?.create?.({
          url: extApi.runtime.getURL("popup.html"),
          type: "popup",
          width: 410,
          height: 660,
          focused: true,
        });
        if (extApi.sidebarAction?.close) {
          await extApi.sidebarAction.close();
        } else {
          window.close();
        }
      } else {
        if (extApi.sidePanel?.open) {
          const curWin = await extApi.windows?.getCurrent?.();
          if (curWin?.id !== undefined) {
            await extApi.sidePanel.open({ windowId: curWin.id });
            window.close();
            return;
          }
        }
        if (extApi.sidebarAction?.open) {
          await extApi.sidebarAction.open();
          window.close();
          return;
        }
        // Fallback: open pop-out resizable standalone window
        await extApi.windows?.create?.({
          url: extApi.runtime.getURL("popup.html?view=sidepanel"),
          type: "popup",
          width: 400,
          height: 760,
          focused: true,
        });
        window.close();
      }
    } catch {
      // ignore if browser blocks programmatic panel switch
    }
  };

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
              className={`sw-eco-link ${item.id === "wallet" && !partyActive ? "sw-eco-link--active" : ""}`}
              aria-current={item.id === "wallet" && !partyActive ? "page" : undefined}
            >
              {item.label}
            </a>
          ))}
          <a href="/extraction-party" className={`sw-eco-link sw-eco-link--party ${partyActive ? "sw-eco-link--active" : ""}`} aria-label="Extraction Party!" aria-current={partyActive ? "page" : undefined}>PARTY!</a>
        </nav>
      )}

      <div className="sw-top-right">
        {mode === "popup" && !isApproval && (
          <button
            type="button"
            className={`sw-icon-btn ${isSidePanel ? "sw-icon-btn--active" : ""}`}
            onClick={() => void handleToggleDock()}
            title={isSidePanel ? "Undock to popup window" : "Dock to sidebar"}
            aria-label={isSidePanel ? "Undock to popup window" : "Dock to sidebar"}
          >
            <DockGlyph docked={isSidePanel} />
          </button>
        )}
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
