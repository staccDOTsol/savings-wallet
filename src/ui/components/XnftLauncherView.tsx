import { useEffect, useMemo, useRef, useState } from "react";
import { EXT_BRIDGE_CHANNEL, type BridgeRequest } from "../../core/protocol.ts";
import {
  XNFT_PROGRAM_ID,
  computeReputationScore,
  type OnchainReviewRecord,
  type OnchainXnftRecord,
  type OnchainXnftsIndex,
} from "../../core/xnft-reviews.ts";
import { shortAddr } from "../constants.ts";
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

type MainnetSort = "rep" | "installs" | "rating" | "name";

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
  onSubmitReview?: (params: { xnft: OnchainXnftRecord; rating: number; uri: string }) => void;
}

export function XnftLauncherView({
  entries,
  loading,
  activeApp,
  autoSaveOn,
  onSelectApp,
  onBridgeRequest,
  onSubmitReview,
}: XnftLauncherViewProps) {
  const [sourceTab, setSourceTab] = useState<"featured" | "mainnet">("featured");
  const [mainnetSort, setMainnetSort] = useState<MainnetSort>("rep");
  const [query, setQuery] = useState("");
  const [cat, setCat] = useState<"all" | XnftCategory>("all");
  const [customUrl, setCustomUrl] = useState("");
  const [customBusy, setCustomBusy] = useState(false);
  const [customErr, setCustomErr] = useState<string | null>(null);
  const [copiedStarter, setCopiedStarter] = useState(false);

  const [onchainIndex, setOnchainIndex] = useState<OnchainXnftsIndex | null>(null);
  const [selectedOnchain, setSelectedOnchain] = useState<OnchainXnftRecord | null>(null);
  const [reviewRating, setReviewRating] = useState(5);
  const [reviewUri, setReviewUri] = useState("");
  const [failedIcons, setFailedIcons] = useState<Record<string, boolean>>({});
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  const activeOrigin = activeApp ? isSafeHttpsOrigin(activeApp.origin) : null;

  // Load real mainnet xNFTs + Coral Review PDAs (zero gate)
  useEffect(() => {
    let alive = true;
    const isExt = typeof location !== "undefined" && /^(chrome|moz)-extension:/i.test(location.protocol);
    const urls = isExt
      ? ["https://wallet.lping.fun/api/xnfts/onchain"]
      : ["/api/xnfts/onchain", "/xnfts/onchain-xnfts.json"];
    (async () => {
      for (const u of urls) {
        try {
          const res = await fetch(u, { headers: { accept: "application/json" } });
          if (!res.ok) continue;
          const j = (await res.json()) as OnchainXnftsIndex;
          if (alive && Array.isArray(j?.xnfts)) {
            setOnchainIndex(j);
            break;
          }
        } catch {
          // try fallback
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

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

  // Match featured entries against mainnet Coral xNFT records by name (honest badge only when matched)
  const onchainByName = useMemo(() => {
    const m = new Map<string, OnchainXnftRecord>();
    for (const r of onchainIndex?.xnfts ?? []) {
      const k = r.name.trim().toLowerCase();
      if (k && (!m.has(k) || r.totalInstalls > (m.get(k)?.totalInstalls ?? 0))) {
        m.set(k, r);
      }
    }
    return m;
  }, [onchainIndex]);

  const reviewsByXnft = useMemo(() => {
    const m = new Map<string, OnchainReviewRecord[]>();
    for (const rv of onchainIndex?.reviewsSample ?? []) {
      const arr = m.get(rv.xnft) ?? [];
      arr.push(rv);
      m.set(rv.xnft, arr);
    }
    return m;
  }, [onchainIndex]);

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

  const mainnetFiltered = useMemo(() => {
    const list = onchainIndex?.xnfts ?? [];
    const q = query.trim().toLowerCase();
    const matched = q
      ? list.filter(
          (x) =>
            x.name.toLowerCase().includes(q) ||
            x.address.toLowerCase().includes(q) ||
            x.publisher.toLowerCase().includes(q) ||
            x.tag.toLowerCase().includes(q),
        )
      : list;
    return [...matched]
      .map((x) => ({
        x,
        rep: computeReputationScore(x.avgRating, x.numRatings, x.totalInstalls, x.suspended),
      }))
      .sort((a, b) => {
        if (mainnetSort === "installs") return b.x.totalInstalls - a.x.totalInstalls;
        if (mainnetSort === "rating") {
          if (b.x.avgRating !== a.x.avgRating) return b.x.avgRating - a.x.avgRating;
          return b.x.numRatings - a.x.numRatings;
        }
        if (mainnetSort === "name") return a.x.name.localeCompare(b.x.name);
        return b.rep - a.rep;
      });
  }, [onchainIndex, query, mainnetSort]);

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

  // On-chain xNFT detail + Permissionless Review composer
  if (selectedOnchain) {
    const rep = computeReputationScore(
      selectedOnchain.avgRating,
      selectedOnchain.numRatings,
      selectedOnchain.totalInstalls,
      selectedOnchain.suspended,
    );
    const sampleReviews = reviewsByXnft.get(selectedOnchain.address) ?? [];
    return (
      <section className="sw-card" aria-label={`${selectedOnchain.name} on-chain reputation`}>
        <div className="sw-card-head">
          <div style={{ display: "inline-flex", alignItems: "center", gap: 8, minWidth: 0 }}>
            <button type="button" className="sw-btn sw-btn--xs" onClick={() => setSelectedOnchain(null)}>
              ← List
            </button>
            <h2 className="sw-card-title" style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
              {selectedOnchain.name}
            </h2>
          </div>
          <span className={`sw-badge mono tnum ${rep >= 60 ? "sw-badge--accent" : ""}`}>
            Rep {rep}
          </span>
        </div>

        <div className="sw-well" style={{ gap: 5, fontSize: 11.5 }}>
          <div className="sw-kv">
            <span className="sw-kv-k">Coral PDA</span>
            <span className="sw-kv-v mono">{shortAddr(selectedOnchain.address, 6, 4)}</span>
          </div>
          <div className="sw-kv">
            <span className="sw-kv-k">Rating</span>
            <span className="sw-kv-v tnum">
              {selectedOnchain.numRatings > 0
                ? `★ ${selectedOnchain.avgRating.toFixed(1)} (${selectedOnchain.numRatings})`
                : "0 reviews"}
            </span>
          </div>
          <div className="sw-kv">
            <span className="sw-kv-k">Installs</span>
            <span className="sw-kv-v mono tnum">{selectedOnchain.totalInstalls.toLocaleString()}</span>
          </div>
          <div className="sw-kv">
            <span className="sw-kv-k">Curator</span>
            <span className="sw-kv-v">
              {selectedOnchain.curator?.verified ? "Verified ✓" : "Open / Permissionless"}
            </span>
          </div>
          <div className="sw-kv">
            <span className="sw-kv-k">Kind</span>
            <span className="sw-kv-v mono">
              {selectedOnchain.kind} · {selectedOnchain.tag}
              {selectedOnchain.suspended ? " · SUSPENDED" : ""}
            </span>
          </div>
        </div>

        {selectedOnchain.kind === "app" && !selectedOnchain.suspended && (
          <div className="sw-well sw-well--accent" style={{ gap: 8 }}>
            <div className="sw-card-head">
              <span className="sw-section-kicker">Post On-Chain Review (1–5★)</span>
              <span className="sw-badge mono" style={{ fontSize: 9.5 }}>
                [&quot;review&quot;, xnft, author]
              </span>
            </div>
            <div style={{ display: "flex", gap: 6 }}>
              {[1, 2, 3, 4, 5].map((s) => (
                <button
                  key={s}
                  type="button"
                  className={`sw-btn sw-btn--xs ${reviewRating === s ? "sw-btn--primary" : ""}`}
                  style={{ flex: 1 }}
                  onClick={() => setReviewRating(s)}
                >
                  {s}★
                </button>
              ))}
            </div>
            <input
              type="text"
              className="sw-input mono"
              style={{ padding: "7px 9px", fontSize: 11 }}
              value={reviewUri}
              onChange={(e) => setReviewUri(e.target.value)}
              placeholder="Optional https:// comment JSON URI"
              aria-label="Optional review comment URI"
            />
            <button
              type="button"
              className="sw-btn sw-btn--sm sw-btn--primary sw-btn--full"
              disabled={!onSubmitReview}
              onClick={() =>
                onSubmitReview?.({ xnft: selectedOnchain, rating: reviewRating, uri: reviewUri })
              }
            >
              {onSubmitReview
                ? `Preview & Sign ${reviewRating}★ Review`
                : "Unlock Wallet to Post Review"}
            </button>
            <div className="sw-row-sub" style={{ fontSize: 10, whiteSpace: "normal" }}>
              Enforced on-chain ({shortAddr(XNFT_PROGRAM_ID, 6, 4)}): no self-review by publisher or master token owner. Auto-prepends install PDA if missing.
            </div>
          </div>
        )}

        {sampleReviews.length > 0 && (
          <div className="sw-well" style={{ gap: 6 }}>
            <span className="sw-section-kicker">Indexed Reviews ({sampleReviews.length})</span>
            {sampleReviews.slice(0, 6).map((rv) => (
              <div key={rv.address} className="sw-kv" style={{ fontSize: 11 }}>
                <span className="sw-kv-k mono">{shortAddr(rv.author, 4, 4)}</span>
                <span className="sw-kv-v tnum" style={{ color: "var(--accent-hi)" }}>
                  {"★".repeat(Math.max(1, Math.min(5, rv.rating)))} ({rv.rating}/5)
                </span>
              </div>
            ))}
          </div>
        )}
      </section>
    );
  }

  // In-wallet embedded xNFT runtime host
  if (activeApp && activeOrigin) {
    const accent = safeAccent(activeApp.accentColor);
    const matchedOnchain = onchainByName.get(activeApp.name.trim().toLowerCase());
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
            {matchedOnchain ? (
              <button
                type="button"
                className="sw-badge sw-badge--accent tnum"
                style={{ padding: "1px 6px", fontSize: 9.5, cursor: "pointer" }}
                onClick={() => {
                  onSelectApp(null);
                  setSelectedOnchain(matchedOnchain);
                }}
                title="View on-chain Coral reviews & reputation"
              >
                {matchedOnchain.numRatings > 0
                  ? `★ ${matchedOnchain.avgRating.toFixed(1)} (${matchedOnchain.numRatings})`
                  : "0 reviews"}
              </button>
            ) : activeApp.verifiedPrograms ? (
              <span className="sw-badge sw-badge--accent" style={{ padding: "1px 6px", fontSize: 9.5 }}>
                Verified
              </span>
            ) : (
              <span
                className="sw-badge"
                style={{ padding: "1px 6px", fontSize: 9.5 }}
                title="Free-market app — protected by pre-sign simulation & Auto-Approve safety caps"
              >
                {activeApp.author === "unlisted" ? "UNLISTED · Free-market" : "0 on-chain reviews"}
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
          <span className="sw-badge sw-badge--accent tnum">
            {onchainIndex ? `${onchainIndex.totalCount} Chain · ${onchainIndex.reviewsCount} Reviews` : `${entries.length} Live`}
          </span>
        </div>
        <span className="sw-row-sub mono" style={{ flexShrink: 0 }}>0x81 Runtime</span>
      </div>

      <div className="sw-seg" role="tablist" aria-label="xNFT source">
        <button
          type="button"
          role="tab"
          aria-selected={sourceTab === "featured"}
          className={`sw-seg-btn ${sourceTab === "featured" ? "sw-seg-btn--active" : ""}`}
          onClick={() => setSourceTab("featured")}
        >
          Built-in ({entries.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={sourceTab === "mainnet"}
          className={`sw-seg-btn ${sourceTab === "mainnet" ? "sw-seg-btn--active" : ""}`}
          onClick={() => setSourceTab("mainnet")}
        >
          Mainnet ({onchainIndex?.totalCount ?? 262})
        </button>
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
        placeholder={sourceTab === "mainnet" ? "Search 262 mainnet xNFTs, publisher…" : "Search xNFTs, pools, games…"}
        aria-label="Search xNFTs"
      />

      {sourceTab === "featured" ? (
        <>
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
                        overflow: "hidden",
                        position: "relative",
                      }}
                    >
                      {!failedIcons[app.id] ? (
                        <img
                          src={`https://wallet.lping.fun/api/icon?origin=${encodeURIComponent(safeUrl)}`}
                          alt=""
                          width={26}
                          height={26}
                          loading="lazy"
                          style={{ width: 26, height: 26, objectFit: "contain", borderRadius: 6 }}
                          onError={() =>
                            setFailedIcons((prev) => (prev[app.id] ? prev : { ...prev, [app.id]: true }))
                          }
                        />
                      ) : (
                        app.iconText
                      )}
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
        </>
      ) : (
        <>
          <div className="sw-xnft-chips" role="tablist" aria-label="Reputation sort">
            {(
              [
                ["rep", "TOP REP"],
                ["installs", "INSTALLS"],
                ["rating", "★ RATING"],
                ["name", "A–Z"],
              ] as Array<[MainnetSort, string]>
            ).map(([id, lbl]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={mainnetSort === id}
                className={`sw-xnft-chip ${mainnetSort === id ? "sw-xnft-chip--active" : ""}`}
                onClick={() => setMainnetSort(id)}
              >
                {lbl}
              </button>
            ))}
          </div>

          {!onchainIndex ? (
            <div className="sw-row-sub">Loading live mainnet index…</div>
          ) : mainnetFiltered.length === 0 ? (
            <div className="sw-row-sub">No matching mainnet xNFTs.</div>
          ) : (
            <div className="sw-list" style={{ maxHeight: "max(360px, calc(100vh - 280px))", overflowY: "auto" }}>
              {mainnetFiltered.slice(0, 60).map(({ x, rep }) => (
                <button
                  key={x.address}
                  type="button"
                  className="sw-row"
                  style={{ width: "100%", textAlign: "left", cursor: "pointer" }}
                  onClick={() => setSelectedOnchain(x)}
                >
                  <div className="sw-row-left" style={{ minWidth: 0 }}>
                    <span className="sw-avatar" style={{ fontSize: 10 }}>
                      {x.name.slice(0, 3).toUpperCase()}
                    </span>
                    <div className="sw-row-meta" style={{ minWidth: 0 }}>
                      <span className="sw-row-title" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {x.name}
                        {x.curator?.verified ? " ✓" : ""}
                      </span>
                      <span className="sw-row-sub mono">
                        {x.totalInstalls.toLocaleString()} installs · {x.numRatings > 0 ? `★${x.avgRating.toFixed(1)} (${x.numRatings})` : "0 reviews"}
                      </span>
                    </div>
                  </div>
                  <div className="sw-row-right tnum">
                    <span className={`sw-badge mono ${rep >= 60 ? "sw-badge--accent" : ""}`} style={{ fontSize: 10 }}>
                      Rep {rep}
                    </span>
                  </div>
                </button>
              ))}
            </div>
          )}
        </>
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
