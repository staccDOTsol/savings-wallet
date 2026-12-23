import { useState } from "react";
import { fmtSol, fmtUsd, shortAddr, solscanAccount } from "../constants.ts";
import type {
  ActiveAccountMode,
  ModulesConfig,
  SwigAccountState,
  WalletPortfolio,
} from "../types.ts";
import {
  CheckGlyph,
  CopyGlyph,
  ExternalGlyph,
  RefreshGlyph,
  SendGlyph,
  ShieldGlyph,
  SwapGlyph,
} from "./Icons.tsx";

interface WalletHomeViewProps {
  eoaAddress: string;
  swigState: SwigAccountState;
  activeMode: ActiveAccountMode;
  watchOnly: boolean;
  portfolio: WalletPortfolio;
  modules: ModulesConfig;
  swigEngineOn: boolean;
  swapLockBusy?: boolean;
  swapLockStatus?: string | null;
  accountLabel?: string;
  accountCount?: number;
  onOpenAccounts?: () => void;
  onSelectMode: (mode: ActiveAccountMode) => void;
  onOpenSend: () => void;
  onOpenRules: () => void;
  onRefresh: () => void;
  onQuickSwapLock?: () => void;
}

export function WalletHomeView({
  eoaAddress,
  swigState,
  activeMode,
  watchOnly,
  portfolio,
  modules,
  swigEngineOn,
  swapLockBusy = false,
  swapLockStatus = null,
  accountLabel,
  accountCount = 1,
  onOpenAccounts,
  onSelectMode,
  onOpenSend,
  onOpenRules,
  onRefresh,
  onQuickSwapLock,
}: WalletHomeViewProps) {
  const [copied, setCopied] = useState(false);
  const [showAllOrca, setShowAllOrca] = useState(false);

  const activeAddress =
    activeMode === "swig" && swigState.deployed && (swigState.walletAddress || swigState.pda)
      ? swigState.walletAddress || swigState.pda
      : eoaAddress;

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(activeAddress);
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    } catch {
      // ignore clipboard errors
    }
  }

  return (
    <section className="sw-card" aria-label="Wallet overview">
      <div className="sw-addr-row">
        {swigEngineOn ? (
          <div className="sw-mode-toggle" role="tablist" aria-label="Account mode">
            <button
              type="button"
              role="tab"
              aria-selected={activeMode === "swig"}
              className={`sw-mode-opt ${activeMode === "swig" ? "sw-mode-opt--active" : ""}`}
              onClick={() => onSelectMode("swig")}
            >
              Swig PDA
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeMode === "eoa"}
              className={`sw-mode-opt ${activeMode === "eoa" ? "sw-mode-opt--active" : ""}`}
              onClick={() => onSelectMode("eoa")}
            >
              EOA
            </button>
          </div>
        ) : (
          <span className="sw-badge">EOA</span>
        )}

        <div style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
          {onOpenAccounts && (
            <button
              type="button"
              className="sw-addr-pill"
              onClick={onOpenAccounts}
              title="Switch, create, or import wallets"
              style={{ fontWeight: 600 }}
            >
              <span>{accountLabel || "Main"}</span>
              <span className="tnum" style={{ opacity: 0.7 }}>{accountCount > 1 ? `·${accountCount}` : ""} ▾</span>
            </button>
          )}
          <button
            type="button"
            className="sw-addr-pill mono"
            onClick={handleCopy}
            title={`Copy ${activeAddress}`}
          >
            <span>{shortAddr(activeAddress, 4, 4)}</span>
            {copied ? (
              <span style={{ color: "var(--accent)" }}>
                <CheckGlyph size={11} />
              </span>
            ) : (
              <CopyGlyph size={11} />
            )}
          </button>
          <a
            href={solscanAccount(activeAddress)}
            target="_blank"
            rel="noreferrer"
            className="sw-icon-btn"
            style={{ width: 26, height: 26, borderRadius: 9999 }}
            title="View on Solscan"
            aria-label="View address on Solscan"
          >
            <ExternalGlyph size={11} />
          </a>
          <button
            type="button"
            className="sw-icon-btn"
            style={{ width: 26, height: 26, borderRadius: 9999 }}
            onClick={onRefresh}
            title="Refresh live balances"
            aria-label="Refresh balances"
          >
            <RefreshGlyph size={11} />
          </button>
        </div>
      </div>

      <div className="sw-balance-hero">
        <div className="sw-balance-usd tnum">
          {portfolio.totalUsd !== null ? fmtUsd(portfolio.totalUsd) : "$—"}
        </div>
        <div className="sw-balance-sub tnum">
          <span>{fmtSol(portfolio.solBalance, 4)} SOL</span>
          {activeMode === "swig" && !swigState.deployed && (
            <span className="sw-badge">PDA Undeployed</span>
          )}
          {watchOnly && <span className="sw-badge">Watch Only</span>}
        </div>
      </div>

      <div className="sw-action-grid">
        <button
          type="button"
          className="sw-action-btn"
          onClick={onOpenSend}
          disabled={watchOnly}
        >
          <SendGlyph size={15} />
          <span>Send</span>
        </button>
        <button type="button" className="sw-action-btn" onClick={onOpenRules}>
          <ShieldGlyph size={15} />
          <span>Rules</span>
        </button>
        <a
          className="sw-action-btn sw-action-btn--primary"
          href="https://jup.lping.fun"
          target="_blank"
          rel="noreferrer"
        >
          <SwapGlyph size={15} />
          <span>Swap &amp; Lock</span>
        </a>
      </div>

      {portfolio.error && (
        <div
          className={`sw-alert ${
            portfolio.error.startsWith("Token list limited") ? "" : "sw-alert--danger"
          }`}
        >
          {portfolio.error}
        </div>
      )}

      <div className="sw-field">
        <div className="sw-card-head">
          <span className="sw-section-kicker">Balances</span>
          <span className="sw-row-sub tnum">
            {portfolio.loading ? "Syncing…" : `${portfolio.tokens.length + 1} assets`}
          </span>
        </div>

        <div className="sw-list">
          <div className="sw-row">
            <div className="sw-row-left">
              <span
                className="sw-avatar"
                style={portfolio.solLogoUrl ? { padding: 0, overflow: "hidden" } : undefined}
              >
                {portfolio.solLogoUrl ? (
                  <img
                    src={portfolio.solLogoUrl}
                    alt="SOL"
                    width={28}
                    height={28}
                    style={{ width: "100%", height: "100%", objectFit: "cover", borderRadius: "50%" }}
                    onError={(e) => {
                      e.currentTarget.style.display = "none";
                    }}
                  />
                ) : (
                  "SOL"
                )}
              </span>
              <div className="sw-row-meta">
                <span className="sw-row-title">Solana</span>
                <span className="sw-row-sub">
                  {portfolio.solPriceUsd !== null ? fmtUsd(portfolio.solPriceUsd) : "Native"}
                </span>
              </div>
            </div>
            <div className="sw-row-right tnum">
              <span className="sw-row-val">{fmtSol(portfolio.solBalance, 4)}</span>
              <span className="sw-row-sub">
                {portfolio.solUsd !== null ? fmtUsd(portfolio.solUsd) : "—"}
              </span>
            </div>
          </div>

          {portfolio.tokens.map((tok) => (
            <div
              key={tok.tokenAccount}
              className={`sw-row ${tok.highlight === "torosol" ? "sw-row--highlight" : ""}`}
            >
              <div className="sw-row-left">
                <span
                  className={`sw-avatar ${tok.highlight === "torosol" ? "sw-avatar--accent" : ""}`}
                  style={tok.logoUrl ? { padding: 0, overflow: "hidden" } : undefined}
                >
                  {tok.logoUrl ? (
                    <img
                      src={tok.logoUrl}
                      alt={tok.symbol}
                      width={28}
                      height={28}
                      style={{ width: "100%", height: "100%", objectFit: "cover", borderRadius: "50%" }}
                      onError={(e) => {
                        e.currentTarget.style.display = "none";
                      }}
                    />
                  ) : (
                    tok.symbol.slice(0, 4)
                  )}
                </span>
                <div className="sw-row-meta">
                  <span className="sw-row-title">
                    <span>{tok.symbol}</span>
                    {tok.program === "t22" && (
                      <span
                        className={`sw-badge ${tok.highlight === "torosol" ? "sw-badge--accent" : ""}`}
                        style={{ padding: "1px 5px", fontSize: 9.5 }}
                      >
                        T22
                      </span>
                    )}
                  </span>
                  <span className="sw-row-sub mono">{shortAddr(tok.mint, 4, 4)}</span>
                </div>
              </div>
              <div className="sw-row-right tnum">
                <span className="sw-row-val">{fmtSol(tok.amountUi, tok.decimals >= 6 ? 4 : 2)}</span>
                <span className="sw-row-sub">
                  {tok.usdValue !== null ? fmtUsd(tok.usdValue) : "—"}
                </span>
              </div>
            </div>
          ))}
        </div>
      </div>

      {portfolio.nfts.length > 0 && (() => {
        const orcaNfts = portfolio.nfts.filter((n) => n.isOrcaPosition);
        const otherNfts = portfolio.nfts.filter((n) => !n.isOrcaPosition);
        return (
          <div className="sw-field">
            <div className="sw-card-head">
              <span className="sw-section-kicker">Locked Orca &amp; NFTs</span>
              <span className="sw-badge sw-badge--accent tnum">{portfolio.nfts.length}</span>
            </div>
            <div className="sw-list">
              {orcaNfts.length > 0 && (
                <>
                  <button
                    type="button"
                    className="sw-row sw-row--highlight"
                    style={{ width: "100%", textAlign: "left", cursor: "pointer" }}
                    onClick={() => setShowAllOrca((v) => !v)}
                  >
                    <div className="sw-row-left">
                      <span className="sw-avatar sw-avatar--accent">LP</span>
                      <div className="sw-row-meta">
                        <span className="sw-row-title">
                          {orcaNfts.length === 1
                            ? "Orca Locked Position"
                            : `${orcaNfts.length} Locked Orca Positions`}
                        </span>
                        <span className="sw-row-sub mono">
                          {orcaNfts.length === 1
                            ? shortAddr(orcaNfts[0].mint, 6, 4)
                            : `Aggregated · ${showAllOrca ? "hide" : "tap to expand"}`}
                        </span>
                      </div>
                    </div>
                    <span className="sw-badge sw-badge--accent tnum">
                      {orcaNfts.length} {showAllOrca ? "▴" : "▾"}
                    </span>
                  </button>
                  {showAllOrca &&
                    orcaNfts.map((nft) => (
                      <div
                        key={nft.tokenAccount}
                        className="sw-row"
                        style={{ paddingLeft: 18, opacity: 0.92 }}
                      >
                        <div className="sw-row-left">
                          <span className="sw-avatar" style={{ fontSize: 10 }}>LP</span>
                          <div className="sw-row-meta">
                            <span className="sw-row-title">Orca Position NFT</span>
                            <span className="sw-row-sub mono">{shortAddr(nft.mint, 6, 4)}</span>
                          </div>
                        </div>
                        <a
                          href={solscanAccount(nft.mint)}
                          target="_blank"
                          rel="noreferrer"
                          className="sw-btn sw-btn--xs"
                        >
                          NFT
                        </a>
                      </div>
                    ))}
                </>
              )}
              {otherNfts.slice(0, 6).map((nft) => (
                <div key={nft.tokenAccount} className="sw-row">
                  <div className="sw-row-left">
                    <span className="sw-avatar">NFT</span>
                    <div className="sw-row-meta">
                      <span className="sw-row-title">{nft.symbol}</span>
                      <span className="sw-row-sub mono">{shortAddr(nft.mint, 6, 4)}</span>
                    </div>
                  </div>
                  <a
                    href={solscanAccount(nft.mint)}
                    target="_blank"
                    rel="noreferrer"
                    className="sw-btn sw-btn--xs"
                  >
                    NFT
                  </a>
                </div>
              ))}
            </div>
          </div>
        );
      })()}

      {modules.swapLock && onQuickSwapLock && (
        <div className="sw-well sw-well--accent">
          <div className="sw-card-head" style={{ flexWrap: "wrap", gap: 8 }}>
            <div style={{ flex: "1 1 170px", minWidth: 0 }}>
              <div style={{ fontSize: 12.5, fontWeight: 700, color: "var(--text)" }}>
                0.05 SOL Swap &amp; Lock
              </div>
              <div className="sw-row-sub" style={{ whiteSpace: "normal" }}>
                Orca 12Nq · 45/45 bps · +0.0001 SOL RPC pool · 0x81
              </div>
            </div>
            <button
              type="button"
              className="sw-btn sw-btn--primary sw-btn--sm"
              style={{ flexShrink: 0 }}
              disabled={swapLockBusy}
              onClick={onQuickSwapLock}
            >
              {swapLockBusy ? "Building…" : "Preview v1"}
            </button>
          </div>
          {swapLockStatus && <div role="status" className="sw-row-sub" style={{ whiteSpace: "normal", overflowWrap: "anywhere" }}>{swapLockStatus}</div>}
        </div>
      )}

      {modules.gobbler && (
        <div className="sw-well">
          <div className="sw-card-head">
            <div>
              <div style={{ fontSize: 12.5, fontWeight: 700, color: "var(--text)" }}>
                LP Gobbler (DAMM v2)
              </div>
              <div className="sw-row-sub">
                Self-signed 50/50 locked NFT back to your wallet
              </div>
            </div>
            <span className="sw-badge">Preview</span>
          </div>
          <a
            href="https://lping.fun"
            target="_blank"
            rel="noreferrer"
            className="sw-btn sw-btn--sm sw-btn--full"
          >
            Open lping.fun
          </a>
        </div>
      )}
    </section>
  );
}
