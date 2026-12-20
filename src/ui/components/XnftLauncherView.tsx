import { useEffect, useMemo, useRef, useState } from "react";
import { EXT_BRIDGE_CHANNEL, type BridgeRequest } from "../../core/protocol.ts";
import type { XnftCategory, XnftEntry } from "../types.ts";
import { CheckGlyph, CopyGlyph, ExternalGlyph } from "./Icons.tsx";

const CATEGORIES: Array<{ id: "all" | XnftCategory; label: string }> = [
  { id: "all", label: "ALL" },
  { id: "swap-lock", label: "SWAP-LOCK" },
  { id: "lst", label: "LST" },
  { id: "games", label: "GAMES" },
  { id: "trading", label: "TRADING" },
  { id: "rpc", label: "RPC" },
  { id: "tools", label: "TOOLS" },
];

const ALLOWED_METHODS = new Set<string>([
  "connect",
  "disconnect",
  "getStatus",
  "signMessage",
  "signTransaction",
  "signAllTransactions",
  "signAndSendTransaction",
  "signTransactionV1",
  "signAndSendTransactionV1",
  "requestAppSession",
]);

const STARTER_JSON = JSON.stringify(
  {
    id: "my-solana-xnft",
    name: "My Solana xNFT",
    shortName: "MyApp",
    origin: "https://example.com",
    iconText: "MA",
    accentColor: "#a3e635",
    category: "tools",
    embeddable: true,
    chain: "solana",
    verifiedPrograms: false,
    programIds: [],
    programLabels: [],
    solRecurringCapLamports: "100000000",
    solRecurringCapUi: "0.1 SOL / 24h",
    sessionDurationLabel: "24h",
    author: "your-handle",
    description: "One-line description of your Solana app.",
    status: "wip",
  },
  null,
  2,
);

function isSafeHttpsOrigin(raw: string): string | null {
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:") return null;
    return u.origin;
  } catch {
    return null;
  }
}

function safeAccent(color: string | undefined): string {
  if (color && /^#[0-9a-fA-F]{3,8}$/.test(color)) return color;
  return "#a3e635";
}

export interface XnftBridgeHandlerParams {
  app: XnftEntry;
  origin: string;
  request: BridgeRequest;
  reply: (ok: boolean, result?: unknown, error?: string) => void;
}

interface XnftLauncherViewProps {
  entries: XnftEntry[];
  loading: boolean;
  activeApp: XnftEntry | null;
  autoSaveOn: boolean;
  onSelectApp: (app: XnftEntry | null) => void;
  onBridgeRequest: (params: XnftBridgeHandlerParams) => void;
}

export function XnftLauncherView({
  entries,
  loading,
  activeApp,
  autoSaveOn,
  onSelectApp,
  onBridgeRequest,
}: XnftLauncherViewProps) {
  const [query, setQuery] = useState("");
  const [cat, setCat] = useState<"all" | XnftCategory>("all");
  const [customUrl, setCustomUrl] = useState("");
  const [customBusy, setCustomBusy] = useState(false);
  const [customErr, setCustomErr] = useState<string | null>(null);
  const [copiedStarter, setCopiedStarter] = useState(false);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  const activeOrigin = activeApp ? isSafeHttpsOrigin(activeApp.origin) : null;

  // Strict postMessage wallet bridge scoped strictly to the active iframe + exact origin
  useEffect(() => {
    if (!activeApp || !activeOrigin) return;

    const onMessage = (event: MessageEvent) => {
      const frameWin = iframeRef.current?.contentWindow;
      if (!frameWin || event.source !== frameWin) return;
      if (event.origin !== activeOrigin) return;

      const data = event.data as Record<string, unknown> | null;
      if (!data || typeof data !== "object") return;
      const channel = data.channel;
      if (channel !== EXT_BRIDGE_CHANNEL && channel !== "swig-xnft") return;
      if (data.direction !== "page-to-ext" && data.direction !== undefined) return;
      const id = typeof data.id === "string" ? data.id : "";
      const method = typeof data.method === "string" ? data.method : "";
      if (!id || !ALLOWED_METHODS.has(method)) return;

      const reply = (ok: boolean, result?: unknown, error?: string) => {
        try {
          frameWin.postMessage(
            {
              channel,
              direction: "ext-to-page",
              id,
              ok,
              ...(ok ? { result } : { error: error ?? "Rejected" }),
            },
            activeOrigin,
          );
        } catch {
          // ignore closed iframe
        }
      };

      onBridgeRequest({
        app: activeApp,
        origin: activeOrigin,
        request: {
          channel: EXT_BRIDGE_CHANNEL,
          direction: "page-to-ext",
          id,
          method: method as BridgeRequest["method"],
          params: (data.params ?? undefined) as BridgeRequest["params"],
        },
        reply,
      });
    };

    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [activeApp, activeOrigin, onBridgeRequest]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return entries.filter((app) => {
      if (cat !== "all" && app.category !== cat) return false;
      if (!q) return true;
      return (
        app.name.toLowerCase().includes(q) ||
        app.shortName.toLowerCase().includes(q) ||
        app.origin.toLowerCase().includes(q) ||
        app.description.toLowerCase().includes(q)
      );
    });
  }, [entries, query, cat]);

  const handleCopyStarter = async () => {
    try {
      await navigator.clipboard.writeText(STARTER_JSON);
      setCopiedStarter(true);
      setTimeout(() => setCopiedStarter(false), 1400);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleLoadAnyUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    setCustomErr(null);
    const trimmed = customUrl.trim();
    const normalized = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const safeOrigin = isSafeHttpsOrigin(normalized);
    if (!safeOrigin) {
      setCustomErr("Enter a valid https:// URL or *.xnft.json manifest URL.");
      return;
    }

    let launchOrigin = normalized;
    let displayName = new URL(normalized).hostname;
    let iconText = displayName.replace(/^www\./, "").slice(0, 3).toUpperCase() || "APP";
    let description = "Unlisted free-market app loaded directly by URL.";

    if (normalized.toLowerCase().endsWith(".json")) {
      setCustomBusy(true);
      try {
        const res = await fetch(normalized, { headers: { accept: "application/json" } });
        if (!res.ok) throw new Error(`Manifest fetch failed: HTTP ${res.status}`);
        const manifest = (await res.json()) as {
          name?: string;
          description?: string;
          entrypoints?: { default?: { web?: string } };
        };
        const webUrl = manifest?.entrypoints?.default?.web;
        if (!webUrl || !isSafeHttpsOrigin(webUrl)) {
          throw new Error("Manifest missing valid https:// entrypoints.default.web");
        }
        launchOrigin = webUrl;
        displayName = manifest.name || new URL(webUrl).hostname;
        iconText = displayName.slice(0, 3).toUpperCase();
        description = manifest.description || description;
      } catch (err) {
        setCustomErr(err instanceof Error ? err.message : "Could not load manifest JSON");
        setCustomBusy(false);
        return;
      } finally {
        setCustomBusy(false);
      }
    }

    onSelectApp({
      id: `unlisted-${Date.now()}`,
      name: displayName,
      shortName: displayName.slice(0, 12),
      origin: launchOrigin,
      iconText,
      accentColor: "#9ca3af",
      category: "tools",
      embeddable: true,
      chain: "solana",
      verifiedPrograms: false,
      programIds: [],
      programLabels: [],
      solRecurringCapLamports: "100000000",
      solRecurringCapUi: "0.1 SOL / 24h",
      sessionDurationLabel: "24h",
      author: "unlisted",
      description,
      status: "wip",
    });
    setCustomUrl("");
  };

  // In-wallet embedded xNFT runtime host
  if (activeApp && activeOrigin) {
    const accent = safeAccent(activeApp.accentColor);
    return (
      <section className="sw-xnft-host" aria-label={`${activeApp.name} runtime`}>
        <div className="sw-xnft-chrome">
          <div className="sw-xnft-chrome-left">
            <button
              type="button"
              className="sw-btn sw-btn--xs"
              onClick={() => onSelectApp(null)}
            >
              ← Grid
            </button>
            <span
              className="sw-xnft-icon"
              style={{
                width: 24,
                height: 24,
                borderRadius: 7,
                fontSize: 9.5,
                background: `${accent}1f`,
                borderColor: `${accent}66`,
              }}
            >
              {activeApp.iconText}
            </span>
            <span
              style={{
                fontSize: 12.5,
                fontWeight: 700,
                color: "var(--text)",
                whiteSpace: "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis",
              }}
            >
              {activeApp.shortName}
            </span>
            {activeApp.verifiedPrograms ? (
              <span className="sw-badge sw-badge--accent" style={{ padding: "1px 6px", fontSize: 9.5 }}>
                Verified
              </span>
            ) : activeApp.author === "unlisted" ? (
              <span
                className="sw-badge"
                style={{ padding: "1px 6px", fontSize: 9.5 }}
                title="Free-market unlisted app — protected by pre-sign simulation & Auto-Approve safety caps"
              >
                UNLISTED · Free-market
              </span>
            ) : (
              <span
                className="sw-badge"
                style={{ padding: "1px 6px", fontSize: 9.5 }}
                title='On-chain Coral Review PDA ["review", xnft, author] (xnft5aaTo…): 1–5 rating, prevents owner self-review'
              >
                Unreviewed
              </span>
            )}
          </div>

          <div className="sw-xnft-chrome-right">
            <span className="sw-badge mono" style={{ padding: "2px 6px", fontSize: 10 }}>
              {activeApp.solRecurringCapUi}
            </span>
            <span
              className="sw-live-dot"
              title={autoSaveOn ? "Auto-Save ON (0.45% IN/OUT)" : "Auto-Save OFF"}
              style={{ opacity: autoSaveOn ? 1 : 0.4 }}
            >
              {autoSaveOn ? "AS" : ""}
            </span>
            <a
              href={activeOrigin}
              target="_blank"
              rel="noopener noreferrer"
              className="sw-btn sw-btn--xs"
              title={`Pop out ${activeOrigin}`}
            >
              <ExternalGlyph size={11} />
            </a>
          </div>
        </div>

        <iframe
          ref={iframeRef}
          src={activeApp.origin}
          title={activeApp.name}
          className="sw-xnft-frame"
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox"
          allow="clipboard-write"
          referrerPolicy="strict-origin-when-cross-origin"
        />
      </section>
    );
  }

  return (
    <section className="sw-card" aria-label="xNFT Launcher">
      <div className="sw-card-head" style={{ flexWrap: "wrap", rowGap: 6 }}>
        <div style={{ display: "inline-flex", alignItems: "center", gap: 7, flexWrap: "wrap", minWidth: 0 }}>
          <h2 className="sw-card-title">xNFTs</h2>
          <span className="sw-badge sw-badge--accent tnum">{entries.length} Live</span>
        </div>
        <span className="sw-row-sub mono" style={{ flexShrink: 0 }}>0x81 Runtime</span>
        <span
          className="sw-badge mono"
          style={{ fontSize: 10, maxWidth: "100%", overflow: "hidden", textOverflow: "ellipsis" }}
          title='Permissionless on-chain reviews via Coral xNFT program xnft5aaToUM4UFETUQfj7NUDUBdvYHTVhNFThEYTm55 — PDA ["review", xnft, author], 1–5 rating, zero editorial gate'
        >
          Open · Permissionless reviews (xnft5aaTo…)
        </span>
      </div>

      <form onSubmit={(e) => void handleLoadAnyUrl(e)} style={{ display: "flex", gap: 6 }}>
        <input
          type="text"
          className="sw-input mono"
          style={{ padding: "7px 10px", fontSize: 11.5 }}
          value={customUrl}
          onChange={(e) => setCustomUrl(e.target.value)}
          placeholder="+ Load any https:// URL or *.xnft.json (zero gate)"
          aria-label="Load any xNFT URL or manifest"
        />
        <button
          type="submit"
          className="sw-btn sw-btn--sm sw-btn--accent-outline"
          style={{ height: 34, flexShrink: 0 }}
          disabled={customBusy || !customUrl.trim()}
        >
          {customBusy ? "…" : "Launch"}
        </button>
      </form>
      {customErr && <div className="sw-alert sw-alert--danger" style={{ padding: "6px 9px", fontSize: 11.5 }}>{customErr}</div>}

      <input
        type="search"
        className="sw-input"
        style={{ padding: "8px 11px", fontSize: 12.5 }}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Search xNFTs, pools, games…"
        aria-label="Search xNFTs"
      />

      <div className="sw-xnft-chips" role="tablist" aria-label="xNFT categories">
        {CATEGORIES.map((c) => (
          <button
            key={c.id}
            type="button"
            role="tab"
            aria-selected={cat === c.id}
            className={`sw-xnft-chip ${cat === c.id ? "sw-xnft-chip--active" : ""}`}
            onClick={() => setCat(c.id)}
          >
            {c.label}
          </button>
        ))}
      </div>

      {loading && entries.length === 0 ? (
        <div className="sw-row-sub">Loading registry…</div>
      ) : filtered.length === 0 ? (
        <div className="sw-row-sub">No matching xNFTs found.</div>
      ) : (
        <div className="sw-xnft-grid">
          {filtered.map((app) => {
            const safeUrl = isSafeHttpsOrigin(app.origin);
            if (!safeUrl) return null;
            const accent = safeAccent(app.accentColor);
            const tileContent = (
              <>
                <span
                  className="sw-xnft-icon"
                  style={{
                    background: `${accent}1c`,
                    borderColor: `${accent}55`,
                  }}
                >
                  {app.iconText}
                  <span
                    className={`sw-xnft-status-dot ${app.status === "wip" ? "sw-xnft-status-dot--wip" : ""}`}
                    title={app.status === "prod" ? "Production" : "WIP"}
                  />
                </span>
                <span className="sw-xnft-name">{app.shortName}</span>
                <span
                  className={`sw-xnft-meta ${app.verifiedPrograms ? "sw-xnft-meta--verified" : ""}`}
                >
                  {!app.embeddable
                    ? "POP-OUT ↗"
                    : app.verifiedPrograms
                      ? "✓ VERIFIED"
                      : app.chain.toUpperCase()}
                </span>
              </>
            );

            if (!app.embeddable) {
              return (
                <a
                  key={app.id}
                  href={safeUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="sw-xnft-tile"
                  title={app.embedNote ? `${app.name} (${app.embedNote})` : app.name}
                >
                  {tileContent}
                </a>
              );
            }

            return (
              <button
                key={app.id}
                type="button"
                className="sw-xnft-tile"
                onClick={() => onSelectApp(app)}
                title={app.description}
              >
                {tileContent}
              </button>
            );
          })}
        </div>
      )}

      <div className="sw-xnft-pr-bar">
        <div style={{ display: "inline-flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <span style={{ fontSize: 12, fontWeight: 700, color: "var(--text)" }}>
            + Submit xNFT PR
          </span>
          <a href="/xnfts/CONTRIBUTING.md" target="_blank" rel="noreferrer" className="sw-chip">
            Guide
          </a>
          <a href="/xnfts/registry.json" target="_blank" rel="noreferrer" className="sw-chip mono">
            registry.json
          </a>
          <a href="/xnfts/xnft.schema.json" target="_blank" rel="noreferrer" className="sw-chip mono">
            schema
          </a>
          <a
            href="https://github.com/staccDOTsol/xnft-v1"
            target="_blank"
            rel="noopener noreferrer"
            className="sw-chip sw-chip--accent"
          >
            xnft-v1 ↗
          </a>
        </div>
        <button
          type="button"
          className="sw-btn sw-btn--xs"
          onClick={() => void handleCopyStarter()}
        >
          {copiedStarter ? <CheckGlyph size={11} /> : <CopyGlyph size={11} />}
          <span>{copiedStarter ? "Copied" : "Copy starter JSON"}</span>
        </button>
      </div>
    </section>
  );
}
