import { useLayoutEffect, useState } from "react";
import { CheckGlyph, CopyGlyph, DownloadGlyph } from "./Icons.tsx";
import stores from "../../../public/extension-stores.json";

type BrowserTarget = "chromium" | "firefox";

function CopyChip({ value }: { value: string }) {
  const [feedback, setFeedback] = useState("");

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setFeedback("Copied");
    } catch {
      setFeedback("Copy failed");
    } finally {
      setTimeout(() => setFeedback(""), 1500);
    }
  };

  return (
    <button
      type="button"
      onClick={() => void handleCopy()}
      className="sw-chip mono"
      style={{
        cursor: "pointer",
        color: feedback ? "var(--accent-hi)" : "var(--text)",
        borderColor: feedback ? "var(--accent-line)" : "var(--line-hi)",
        padding: "2px 6px",
        fontSize: 10.5,
      }}
      title={`Copy ${value}`}
    >
      <span aria-live="polite" style={{ userSelect: "all" }}>{feedback || value}</span>
      {feedback === "Copied" ? <CheckGlyph size={10} /> : <CopyGlyph size={10} />}
    </button>
  );
}

export function ExtensionCard({ ready }: { ready: boolean }) {
  const [target, setTarget] = useState<BrowserTarget>(() =>
    /Firefox\//i.test(navigator.userAgent) ? "firefox" : "chromium",
  );
  useLayoutEffect(() => {
    if (ready && window.location.hash === "#extensions") {
      document.getElementById("extensions")?.scrollIntoView({ block: "start" });
    }
  }, [ready]);
  const isChromium = target === "chromium";
  const active = isChromium ? stores.chrome : stores.firefox;
  const store = isChromium ? "Chrome Web Store" : "Firefox Add-ons";
  const privacyUrl = stores.releaseUrl.replace("/releases/tag/", "/tree/") + "#privacy-and-permissions";

  return (
    <section className="sw-card" id="extensions" aria-label="Browser Extensions">
      <div className="sw-card-head">
        <h2 className="sw-card-title">Extensions</h2>
        <span className="sw-badge sw-badge--accent">v{stores.version} · Unsigned</span>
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

      <div aria-live="polite" style={{ fontSize: 12, color: "var(--text-sec)" }}>
        {store} {active.status}
        {!isChromium && <div>Firefox 140+ · Removed on restart</div>}
      </div>
      <a className="sw-btn sw-btn--primary sw-btn--full" aria-label={`Download ${active.label} ZIP · ${active.sizeLabel}`} href={active.zipUrl} download>
        <DownloadGlyph size={14} />
        <span>Download ZIP · {active.sizeLabel}</span>
      </a>

      <ol className="sw-step-list">
        {isChromium ? (
          <>
            <li className="sw-step">
              <span className="sw-step-num">1</span>
              <span>Verify SHA-256, then unzip</span>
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
              <span>Verify SHA-256 and keep the ZIP</span>
            </li>
            <li className="sw-step" style={{ alignItems: "flex-start" }}>
              <span className="sw-step-num" style={{ marginTop: 1 }}>2</span>
              <span style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 4 }}>
                <CopyChip value="about:debugging" /> → This Firefox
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
      <nav aria-label="Extension files" style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", gap: 8, fontSize: 12 }}>
        <a style={{ color: "var(--accent-hi)" }} href={stores.checksumsUrl} download>SHA-256</a>
        <a style={{ color: "var(--accent-hi)" }} href={stores.sourceZipUrl} download title={stores.sourceSizeLabel}>Source ZIP</a>
        <a style={{ color: "var(--accent-hi)" }} href={stores.releaseUrl} target="_blank" rel="noreferrer">GitHub</a>
        <a style={{ color: "var(--accent-hi)" }} href={privacyUrl} target="_blank" rel="noreferrer">Privacy</a>
      </nav>
    </section>
  );
}
