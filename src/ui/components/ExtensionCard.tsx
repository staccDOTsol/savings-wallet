import { useEffect, useState } from "react";
import { CheckGlyph, CopyGlyph, DownloadGlyph, ExternalGlyph } from "./Icons.tsx";

type BrowserTarget = "chromium" | "firefox";

interface StoreEntry {
  label: string;
  status: "coming_soon" | "live";
  url: string | null;
  zipUrl: string;
  sizeLabel: string;
}

interface ExtensionStoresConfig {
  chrome: StoreEntry;
  firefox: StoreEntry;
  sourceZipUrl: string;
  sourceSizeLabel: string;
  updatedAt?: string;
}

const DEFAULT_STORES: ExtensionStoresConfig = {
  chrome: {
    label: "Chrome / Brave",
    status: "coming_soon",
    url: null,
    zipUrl: "/swig-lping-wallet-chrome-brave-mv3.zip",
    sizeLabel: "314 KB",
  },
  firefox: {
    label: "Firefox",
    status: "coming_soon",
    url: null,
    zipUrl: "/swig-lping-wallet-firefox-mv3.zip",
    sizeLabel: "314 KB",
  },
  sourceZipUrl: "/swig-lping-wallet-source.zip",
  sourceSizeLabel: "151 KB",
};

function isSafeHttpsUrl(u: string | null | undefined): u is string {
  if (!u) return false;
  try {
    return new URL(u).protocol === "https:";
  } catch {
    return false;
  }
}

function CopyChip({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    } catch {
      // ignore clipboard errors in restricted contexts
    }
  };

  return (
    <button
      type="button"
      onClick={() => void handleCopy()}
      className="sw-chip mono"
      style={{
        cursor: "pointer",
        color: copied ? "var(--accent-hi)" : "var(--text)",
        borderColor: copied ? "var(--accent-line)" : "var(--line-hi)",
        padding: "2px 6px",
        fontSize: 10.5,
      }}
      title={`Copy ${value}`}
    >
      <span>{value}</span>
      {copied ? <CheckGlyph size={10} /> : <CopyGlyph size={10} />}
    </button>
  );
}

export function ExtensionCard() {
  const [target, setTarget] = useState<BrowserTarget>("chromium");
  const [stores, setStores] = useState<ExtensionStoresConfig>(DEFAULT_STORES);

  useEffect(() => {
    let alive = true;
    fetch("/extension-stores.json", { headers: { accept: "application/json" } })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: Partial<ExtensionStoresConfig> | null) => {
        if (!alive || !data) return;
        setStores({
          chrome: data.chrome ?? DEFAULT_STORES.chrome,
          firefox: data.firefox ?? DEFAULT_STORES.firefox,
          sourceZipUrl: data.sourceZipUrl ?? DEFAULT_STORES.sourceZipUrl,
          sourceSizeLabel: data.sourceSizeLabel ?? DEFAULT_STORES.sourceSizeLabel,
          updatedAt: data.updatedAt,
        });
      })
      .catch(() => {
        // keep synchronous defaults
      });
    return () => {
      alive = false;
    };
  }, []);

  const isChromium = target === "chromium";
  const active = isChromium ? stores.chrome : stores.firefox;
  const isLive = active.status === "live" && isSafeHttpsUrl(active.url);
  const storeLinkLabel = isChromium ? "Chrome Web Store" : "Firefox Add-ons";
  const zipLabel = isChromium
    ? `Chrome / Brave MV3 .zip (${active.sizeLabel})`
    : `Firefox MV3 .zip (${active.sizeLabel})`;

  return (
    <section className="sw-card" aria-label="Browser Extensions">
      <div className="sw-card-head">
        <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          <h2 className="sw-card-title">Extensions</h2>
          <span className={`sw-badge ${isLive ? "sw-badge--accent" : ""}`}>
            {isLive ? "LIVE" : "COMING SOON"}
          </span>
        </div>
        <span className="sw-badge sw-badge--accent">Native 0x81</span>
      </div>

      <div className="sw-seg" role="tablist" aria-label="Browser target">
        <button
          type="button"
          role="tab"
          aria-selected={isChromium}
          className={`sw-seg-btn ${isChromium ? "sw-seg-btn--active" : ""}`}
          onClick={() => setTarget("chromium")}
        >
          Chrome / Brave
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={!isChromium}
          className={`sw-seg-btn ${!isChromium ? "sw-seg-btn--active" : ""}`}
          onClick={() => setTarget("firefox")}
        >
          Firefox
        </button>
      </div>

      {isLive && (
        <a
          className="sw-btn sw-btn--primary sw-btn--full"
          href={active.url!}
          target="_blank"
          rel="noreferrer"
        >
          <span>{storeLinkLabel}</span>
          <ExternalGlyph size={13} />
        </a>
      )}

      <a
        className={`sw-btn ${isLive ? "sw-btn--sm" : "sw-btn--accent-outline"} sw-btn--full`}
        href={active.zipUrl}
        download
      >
        <DownloadGlyph size={14} />
        <span>{zipLabel}</span>
      </a>

      <ol className="sw-step-list">
        {isChromium ? (
          <>
            <li className="sw-step">
              <span className="sw-step-num">1</span>
              <span>Download &amp; unzip bundle locally</span>
            </li>
            <li className="sw-step" style={{ alignItems: "flex-start" }}>
              <span className="sw-step-num" style={{ marginTop: 1 }}>2</span>
              <span style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 4 }}>
                <CopyChip value="chrome://extensions" />
                <CopyChip value="brave://extensions" />
              </span>
            </li>
            <li className="sw-step">
              <span className="sw-step-num">3</span>
              <span>Developer mode ON → <strong>Load unpacked</strong></span>
            </li>
          </>
        ) : (
          <>
            <li className="sw-step">
              <span className="sw-step-num">1</span>
              <span>Download the <span className="mono">.zip</span> bundle</span>
            </li>
            <li className="sw-step" style={{ alignItems: "flex-start" }}>
              <span className="sw-step-num" style={{ marginTop: 1 }}>2</span>
              <span style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 4 }}>
                <CopyChip value="about:debugging#/runtime/this-firefox" />
              </span>
            </li>
            <li className="sw-step">
              <span className="sw-step-num">3</span>
              <span><strong>Load Temporary Add-on</strong> → pick <span className="mono">.zip</span></span>
            </li>
          </>
        )}
      </ol>

      <div className="sw-divider" />
      <div className="sw-kv">
        <span className="sw-kv-k">
          <a href={stores.sourceZipUrl} download style={{ color: "var(--text-sec)" }}>
            Source .zip ({stores.sourceSizeLabel})
          </a>
        </span>
        <span className="sw-kv-v">
          <a href="/privacy" style={{ color: "var(--accent-hi)" }}>
            Privacy
          </a>
        </span>
      </div>
    </section>
  );
}
