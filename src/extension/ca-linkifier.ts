// Universal Solana CA hyperlink + X $cashtag ("moneything") override + live hover chart popover.
// Off until enabled in Modules, including upgrades from the old default-on setting.
// Zero innerHTML, zero remote scripts, closed Shadow DOM so host CSS never collides.

import type { TokenIntelItem, TokenIntelResponse } from "../core/protocol.ts";
import { decodeBase58, SOL_MINT } from "../core/codec.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const extApi: typeof chrome = (globalThis as any).browser ?? (globalThis as any).chrome;

// A legacy `true` predates the page-data disclosure and is not consent.
export const CA_LINKS_STORAGE_KEY = "swig_lping_ca_links_opt_in_v2";
export type DataPermissions = chrome.permissions.Permissions & { data_collection?: string[] };
const pageData: DataPermissions = { data_collection: ["websiteContent"] };

// Only call from extension pages or the background. Content scripts cannot
// inspect optional permissions, so the background rechecks every lookup.
export async function hasCaLinksPermission(): Promise<boolean> {
  const url = extApi.runtime.getURL("");
  if (url.startsWith("chrome-extension:")) return true;
  if (!url.startsWith("moz-extension:")) return false;
  const grants: DataPermissions = await extApi.permissions.getAll();
  return grants.data_collection?.includes("websiteContent") === true;
}

export async function loadCaLinksEnabled(): Promise<boolean> {
  const stored = await extApi.storage.local.get(CA_LINKS_STORAGE_KEY);
  return stored[CA_LINKS_STORAGE_KEY] === true && await hasCaLinksPermission();
}

export async function setCaLinksConsent(enable: boolean): Promise<void> {
  const firefox = extApi.runtime.getURL("").startsWith("moz-extension:");
  // Firefox requires request() to run directly in the click handler.
  if (enable && firefox && !await extApi.permissions.request(pageData)) {
    throw new Error("Website access declined");
  }
  const result = await extApi.runtime.sendMessage({ type: "swig:setCaLinks", enabled: enable });
  if (result?.caLinksEnabled !== enable) throw new Error("Setting not saved");
  if (!enable && firefox && await hasCaLinksPermission()) {
    await extApi.permissions.remove(pageData);
    if (await hasCaLinksPermission()) throw new Error("Permission still granted");
  }
}

export function watchCaLinksConsent(update: () => void): () => void {
  const changed = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
    if (area === "local" && CA_LINKS_STORAGE_KEY in changes) update();
  };
  extApi.storage.onChanged.addListener(changed);
  extApi.permissions.onRemoved.addListener(update);
  return () => {
    extApi.storage.onChanged.removeListener(changed);
    extApi.permissions.onRemoved.removeListener(update);
  };
}

const BASE58_RE = /\b([1-9A-HJ-NP-Za-km-z]{32,44})\b/g;
const TICKER_FROM_HREF_RE = /[?&]q=%24([A-Za-z][A-Za-z0-9_]{0,14})(?:&|$)/i;
const SKIP_TAGS = new Set([
  "INPUT",
  "TEXTAREA",
  "SELECT",
  "OPTION",
  "SCRIPT",
  "STYLE",
  "NOSCRIPT",
  "SVG",
  "PATH",
  "TITLE",
  "HEAD",
]);
const SKIP_MINTS = new Set([
  "11111111111111111111111111111111",
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
  "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
  "ComputeBudget111111111111111111111111111111",
  "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr",
  "SysvarRent111111111111111111111111111111111",
  "SysvarC1ock11111111111111111111111111111111",
  "Vote111111111111111111111111111111111111111",
  "Stake11111111111111111111111111111111111111",
]);

const FAST_TICKER_MAP: Record<string, string> = {
  SOL: SOL_MINT,
  USDC: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  USDT: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
  TOROSOL: "Gmd2K22WVRjhMH7eFfAWNa2y782zKSgHcgd8Gd457Mzt",
  WIRE: "CafNJDCEJ1cBZzAt6gboYezTmW6RLE4bJr6NrVWopump",
};

const SVG_NS = "http://www.w3.org/2000/svg";

function isValidSolMintCandidate(s: string): boolean {
  if (s.length < 32 || s.length > 44) return false;
  if (SKIP_MINTS.has(s)) return false;
  // Require mix of casing/digits so plain long English words or ALLCAPS tokens are ignored
  if (!/\d/.test(s) && s === s.toLowerCase()) return false;
  try {
    return decodeBase58(s).length === 32;
  } catch {
    return false;
  }
}

function tradeUrlForMint(mint: string): string {
  return `https://jup.lping.fun/?inputMint=${encodeURIComponent(SOL_MINT)}&outputMint=${encodeURIComponent(mint)}`;
}

function fmtUsd(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v) || v <= 0) return "—";
  if (v >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `$${(v / 1e6).toFixed(2)}M`;
  if (v >= 1e3) return `$${(v / 1e3).toFixed(1)}K`;
  return `$${v.toFixed(0)}`;
}

function fmtPrice(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v) || v <= 0) return "—";
  if (v >= 100) return `$${v.toFixed(2)}`;
  if (v >= 1) return `$${v.toFixed(4)}`;
  if (v >= 0.001) return `$${v.toFixed(5)}`;
  if (v >= 0.000001) return `$${v.toFixed(7)}`;
  return `$${v.toExponential(2)}`;
}

function fmtPct(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  return `${v >= 0 ? "+" : ""}${v.toFixed(1)}%`;
}

function fmtAge(createdAt: number | null | undefined): string {
  if (!createdAt || !Number.isFinite(createdAt)) return "—";
  const s = Math.max(0, Math.floor((Date.now() - createdAt) / 1000));
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

function fmtCompact(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  if (v >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
  return String(Math.round(v));
}

function shortMint(m: string): string {
  return `${m.slice(0, 4)}…${m.slice(-4)}`;
}

function isSafeHttpsUrl(u: string | null | undefined): u is string {
  if (!u) return false;
  try {
    return new URL(u).protocol === "https:";
  } catch {
    return false;
  }
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function buildSparkline(points: number[], positive: boolean): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 252 48");
  svg.setAttribute("width", "100%");
  svg.setAttribute("height", "48");
  svg.style.display = "block";
  const color = positive ? "#A3E635" : "#F87171";

  if (!points || points.length < 2) {
    const line = document.createElementNS(SVG_NS, "line");
    line.setAttribute("x1", "0");
    line.setAttribute("y1", "24");
    line.setAttribute("x2", "252");
    line.setAttribute("y2", "24");
    line.setAttribute("stroke", "#2A3442");
    line.setAttribute("stroke-dasharray", "4 4");
    line.setAttribute("stroke-width", "1.5");
    svg.appendChild(line);
    return svg;
  }

  let min = Infinity;
  let max = -Infinity;
  for (const p of points) {
    if (p < min) min = p;
    if (p > max) max = p;
  }
  const span = max - min || max * 0.01 || 1;
  const coords = points.map((p, i) => {
    const x = (i / (points.length - 1)) * 252;
    const y = 43 - ((p - min) / span) * 38;
    return [x, y] as const;
  });

  const d = coords.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  const areaD = `${d} L252,48 L0,48 Z`;

  const fill = document.createElementNS(SVG_NS, "path");
  fill.setAttribute("d", areaD);
  fill.setAttribute("fill", positive ? "rgba(163,230,53,0.12)" : "rgba(248,113,113,0.12)");
  svg.appendChild(fill);

  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("d", d);
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", color);
  path.setAttribute("stroke-width", "2");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  svg.appendChild(path);

  const last = coords[coords.length - 1];
  const dot = document.createElementNS(SVG_NS, "circle");
  dot.setAttribute("cx", last[0].toFixed(1));
  dot.setAttribute("cy", last[1].toFixed(1));
  dot.setAttribute("r", "3");
  dot.setAttribute("fill", color);
  svg.appendChild(dot);

  return svg;
}

const POPOVER_CSS = `
:host { all: initial; }
.card {
  position: fixed;
  z-index: 2147483647;
  width: 288px;
  max-height: calc(100vh - 20px);
  overflow-y: auto;
  background: #0B0F15;
  color: #F3F6FA;
  border: 1px solid #263140;
  border-radius: 12px;
  padding: 10px 11px;
  box-shadow: 0 18px 40px rgba(0, 0, 0, 0.58);
  font-family: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  font-size: 12px;
  line-height: 1.28;
  box-sizing: border-box;
}
.head { display: flex; align-items: center; gap: 8px; }
.logo { width: 28px; height: 28px; border-radius: 999px; background: #151C26; object-fit: cover; flex-shrink: 0; border: 1px solid #263140; }
.logo-fallback { width: 28px; height: 28px; border-radius: 999px; background: #1A2330; color: #A3E635; display: flex; align-items: center; justify-content: center; font-weight: 700; font-size: 11px; flex-shrink: 0; border: 1px solid #2E3B4D; }
.titles { min-width: 0; flex: 1; }
.sym { font-weight: 700; font-size: 13px; color: #FFFFFF; display: flex; align-items: center; gap: 5px; }
.name { font-size: 10.5px; color: #8A97A8; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mint-btn { all: unset; cursor: pointer; font-family: ui-monospace, SFMono-Regular, monospace; font-size: 10px; color: #8A97A8; padding: 1px 5px; border: 1px solid #263140; border-radius: 5px; }
.mint-btn:hover { color: #A3E635; border-color: #4D6B1D; }
.price-row { display: flex; align-items: baseline; justify-content: space-between; margin-top: 8px; }
.price { font-size: 18px; font-weight: 700; font-variant-numeric: tabular-nums; letter-spacing: -0.02em; }
.delta { font-size: 11px; font-weight: 700; padding: 2px 6px; border-radius: 999px; font-variant-numeric: tabular-nums; }
.delta.pos { color: #A3E635; background: rgba(163,230,53,0.14); }
.delta.neg { color: #F87171; background: rgba(248,113,113,0.14); }
.chart-wrap { margin-top: 6px; background: #0E131B; border: 1px solid #1C2532; border-radius: 8px; padding: 4px 2px 2px; }
.chart-cap { font-size: 9.5px; color: #64748B; text-align: right; padding: 0 5px 2px; }
.stats { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; margin-top: 8px; }
.stat { background: #101620; border: 1px solid #1C2532; border-radius: 7px; padding: 5px 6px; }
.stat-k { font-size: 9.5px; color: #7C899A; text-transform: uppercase; letter-spacing: 0.04em; }
.stat-v { font-size: 11px; font-weight: 600; color: #E8EEF6; font-variant-numeric: tabular-nums; margin-top: 1px; }
.matches { margin-top: 8px; display: flex; flex-direction: column; gap: 4px; }
.matches-lbl { font-size: 9.5px; color: #7C899A; text-transform: uppercase; letter-spacing: 0.05em; margin-bottom: 1px; }
.match-row { display: flex; align-items: center; gap: 6px; padding: 3px 6px; border-radius: 7px; border: 1px solid #1F2937; background: #101620; text-decoration: none; color: inherit; cursor: pointer; }
.match-row:hover, .match-row.active { border-color: #6B9423; background: #151E15; }
.match-logo { width: 18px; height: 18px; border-radius: 999px; object-fit: cover; flex-shrink: 0; background: #1E293B; }
.match-info { min-width: 0; flex: 1; }
.match-sym { font-weight: 700; font-size: 11.5px; color: #FFF; }
.match-sub { font-size: 9.5px; color: #7C899A; font-family: ui-monospace, SFMono-Regular, monospace; }
.match-right { text-align: right; font-variant-numeric: tabular-nums; }
.match-p { font-size: 11px; font-weight: 600; color: #E8EEF6; }
.match-m { font-size: 9.5px; color: #8A97A8; }
.cta-row { display: flex; gap: 5px; margin-top: 8px; align-items: center; }
.cta { flex: 1; display: inline-flex; align-items: center; justify-content: center; background: #A3E635; color: #091004; font-weight: 700; font-size: 11.5px; padding: 7px 9px; border-radius: 8px; text-decoration: none; border: none; cursor: pointer; font-family: inherit; }
.cta:hover { background: #BEF264; }
.cta:disabled { opacity: 0.55; cursor: wait; }
.ext { display: inline-flex; align-items: center; justify-content: center; padding: 6px 7px; border-radius: 8px; border: 1px solid #263140; color: #9FB0C3; font-size: 10.5px; text-decoration: none; }
.ext:hover { color: #FFFFFF; border-color: #475569; }
.dd-row { display: flex; gap: 4px; margin-top: 5px; flex-wrap: wrap; }
.dd-pill { font-size: 9.5px; color: #B4C0CE; background: #101620; border: 1px solid #1E2836; border-radius: 5px; padding: 2px 5px; font-variant-numeric: tabular-nums; }
.dd-pill.ok { color: #A3E635; border-color: #364E15; }
.dd-pill.warn { color: #FBBF24; border-color: #5C4312; }
.trade-box { margin-top: 8px; padding: 7px; background: #0E131B; border: 1px solid #1E2836; border-radius: 9px; }
.amt-row { display: grid; grid-template-columns: repeat(4, 1fr); gap: 4px; }
.amt-btn { all: unset; text-align: center; cursor: pointer; font-size: 10px; font-weight: 600; padding: 4px 0; border-radius: 6px; border: 1px solid #263140; color: #9FB0C3; background: #101620; font-variant-numeric: tabular-nums; }
.amt-btn.active, .amt-btn:hover { color: #A3E635; border-color: #6B9423; background: #141E11; }
.q-line { font-size: 10px; color: #8A97A8; margin-top: 5px; display: flex; justify-content: space-between; font-variant-numeric: tabular-nums; }
.q-ok { color: #A3E635; }
.q-err { color: #F87171; }
.muted { font-size: 11px; color: #7C899A; padding: 8px 0; text-align: center; }
`;

export function initCaLinkifier(): void {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  const host = window.location.hostname.toLowerCase();
  if (host === "lping.fun" || host.endsWith(".lping.fun")) return;
  if (!/^https?:$/i.test(window.location.protocol)) return;

  const isX = host === "x.com" || host.endsWith(".x.com") || host === "twitter.com" || host.endsWith(".twitter.com");
  let enabled = false;
  // Callback-style messaging uses Firefox's chrome namespace.
  const runtime = globalThis.chrome?.runtime ?? extApi.runtime;
  let injectedStyle: HTMLStyleElement | null = null;
  let observer: MutationObserver | null = null;
  let scanTimer: number | null = null;

  // Shared Shadow DOM hover card
  let popHost: HTMLDivElement | null = null;
  let popRoot: ShadowRoot | null = null;
  let cardEl: HTMLDivElement | null = null;
  let showTimer: number | null = null;
  let hideTimer: number | null = null;
  let pinned = false;
  let activeKey = "";
  const clientCache = new Map<string, { ts: number; data: TokenIntelResponse }>();
  const mintVerdicts = new Map<string, boolean>();
  const inflightChecks = new Set<string>();
  const linkTitles = new WeakMap<HTMLAnchorElement, string | null>();

  function requestMintCheck(addrs: string[], onDone: () => void) {
    const missing = addrs.filter((a) => !mintVerdicts.has(a) && !inflightChecks.has(a));
    if (missing.length === 0) return;
    missing.forEach((a) => inflightChecks.add(a));
    try {
      runtime.sendMessage(
        { type: "swig:checkMints", addresses: missing },
        (resp: { ok?: boolean; mints?: Record<string, boolean> } | undefined) => {
          missing.forEach((a) => inflightChecks.delete(a));
          if (runtime.lastError || !enabled || !resp?.mints) return;
          let anyTrue = false;
          for (const [k, v] of Object.entries(resp.mints)) {
            mintVerdicts.set(k, Boolean(v));
            if (v) anyTrue = true;
          }
          if (anyTrue) onDone();
        },
      );
    } catch {
      missing.forEach((a) => inflightChecks.delete(a));
    }
  }

  function ensureStyle() {
    if (injectedStyle) return;
    const st = document.createElement("style");
    st.setAttribute("data-sw-lping-style", "1");
    st.textContent = `
      a[data-lping-ca], a[data-lping-ticker] {
        color: inherit !important;
        text-decoration: underline dotted rgba(163,230,53,0.85) !important;
        text-underline-offset: 2px !important;
        cursor: pointer !important;
      }
      a[data-lping-ca]:visited, a[data-lping-ca]:link {
        color: inherit !important;
      }
      a[data-lping-ticker] {
        color: #1D9BF0 !important;
        white-space: nowrap !important;
      }
      a[data-lping-ca]::after {
        content: "↗";
        font-size: 0.78em;
        color: #A3E635;
        margin-left: 2px;
        text-decoration: none;
        display: inline-block;
      }
    `;
    (document.head || document.documentElement).appendChild(st);
    injectedStyle = st;
  }

  function ensurePopover(): HTMLDivElement {
    if (cardEl && popHost) return cardEl;
    popHost = document.createElement("div");
    popHost.setAttribute("data-sw-lping-popover", "1");
    popRoot = popHost.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = POPOVER_CSS;
    cardEl = document.createElement("div");
    cardEl.className = "card";
    cardEl.style.display = "none";
    cardEl.addEventListener("mouseenter", () => {
      if (hideTimer) window.clearTimeout(hideTimer);
    });
    cardEl.addEventListener("mouseleave", () => {
      if (!pinned) scheduleHide();
    });
    popRoot.appendChild(style);
    popRoot.appendChild(cardEl);
    document.documentElement.appendChild(popHost);
    return cardEl;
  }

  function hidePopover(force = false) {
    if (pinned && !force) return;
    pinned = false;
    activeKey = "";
    if (showTimer) window.clearTimeout(showTimer);
    if (hideTimer) window.clearTimeout(hideTimer);
    if (cardEl) cardEl.style.display = "none";
  }

  function scheduleHide() {
    if (hideTimer) window.clearTimeout(hideTimer);
    hideTimer = window.setTimeout(() => hidePopover(false), 220);
  }

  function positionCard(rect: DOMRect) {
    const card = ensurePopover();
    card.style.display = "block";
    const cw = 288;
    const ch = Math.min(card.scrollHeight || card.offsetHeight || 280, window.innerHeight - 20);
    let left = rect.left;
    if (left + cw > window.innerWidth - 10) left = Math.max(10, window.innerWidth - cw - 10);
    let top = rect.bottom + 8;
    if (top + ch > window.innerHeight - 10) {
      top = Math.max(10, window.innerHeight - ch - 10);
      // If card overlaps the anchor line directly, try nudging right beside it
      if (rect.right + 12 + cw <= window.innerWidth - 10) {
        left = rect.right + 12;
      }
    }
    card.style.left = `${Math.max(8, left)}px`;
    card.style.top = `${Math.max(8, top)}px`;
  }

  function renderIntel(
    anchorRect: DOMRect,
    data: TokenIntelResponse,
    selectedIdx = 0,
  ) {
    const card = ensurePopover();
    card.textContent = "";
    if (data.accountKind === "wallet" || data.accountKind === "program") {
      const isProg = data.accountKind === "program";
      const head = el("div", "head");
      head.appendChild(el("div", "logo-fallback", isProg ? "PRG" : "WAL"));
      const titles = el("div", "titles");
      const symLine = el("div", "sym");
      symLine.appendChild(el("span", "", isProg ? "Solana Program" : "Solana Wallet"));
      const copyBtn = el("button", "mint-btn", shortMint(data.query));
      copyBtn.type = "button";
      copyBtn.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        void navigator.clipboard?.writeText(data.query).then(() => {
          copyBtn.textContent = "Copied ✓";
          window.setTimeout(() => (copyBtn.textContent = shortMint(data.query)), 1000);
        });
      });
      symLine.appendChild(copyBtn);
      titles.appendChild(symLine);
      titles.appendChild(
        el(
          "div",
          "name",
          isProg
            ? "Executable account (not a token mint)"
            : `${typeof data.solBalance === "number" ? `${data.solBalance.toFixed(4)} SOL` : "Account"} · Not a token mint`,
        ),
      );
      head.appendChild(titles);
      card.appendChild(head);
      const ctaRow = el("div", "cta-row");
      const scan = el("a", "cta", "View on Solscan ↗");
      scan.href = `https://solscan.io/account/${encodeURIComponent(data.query)}`;
      scan.target = "_blank";
      scan.rel = "noopener noreferrer";
      ctaRow.appendChild(scan);
      card.appendChild(ctaRow);
      positionCard(anchorRect);
      return;
    }

    if (!data.ok || data.items.length === 0) {
      card.appendChild(el("div", "muted", data.error || "No live Solana match found"));
      if (data.kind === "mint" && data.accountKind === "mint") {
        const row = el("div", "cta-row");
        const cta = el("a", "cta", "Trade on jup.lping.fun →");
        cta.href = tradeUrlForMint(data.query);
        cta.target = "_blank";
        cta.rel = "noopener noreferrer";
        row.appendChild(cta);
        card.appendChild(row);
      }
      positionCard(anchorRect);
      return;
    }

    const item = data.items[selectedIdx] ?? data.items[0];
    // Header
    const head = el("div", "head");
    if (isSafeHttpsUrl(item.logoUrl)) {
      const img = document.createElement("img");
      img.className = "logo";
      img.src = item.logoUrl;
      img.alt = item.symbol;
      head.appendChild(img);
    } else {
      head.appendChild(el("div", "logo-fallback", item.symbol.slice(0, 3).toUpperCase()));
    }
    const titles = el("div", "titles");
    const symLine = el("div", "sym");
    symLine.appendChild(el("span", "", `$${item.symbol}`));
    const copyBtn = el("button", "mint-btn", shortMint(item.mint));
    copyBtn.type = "button";
    copyBtn.title = "Copy CA";
    copyBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      void navigator.clipboard?.writeText(item.mint).then(() => {
        copyBtn.textContent = "Copied ✓";
        window.setTimeout(() => (copyBtn.textContent = shortMint(item.mint)), 1000);
      });
    });
    symLine.appendChild(copyBtn);
    titles.appendChild(symLine);
    titles.appendChild(el("div", "name", `${item.name}${item.dexId ? ` · ${item.dexId}` : ""}`));
    head.appendChild(titles);
    card.appendChild(head);

    // Price + 24h delta
    const priceRow = el("div", "price-row");
    priceRow.appendChild(el("div", "price", fmtPrice(item.priceUsd)));
    const isPos = (item.change24h ?? item.change1h ?? 0) >= 0;
    priceRow.appendChild(
      el("div", `delta ${isPos ? "pos" : "neg"}`, `24h ${fmtPct(item.change24h)}`),
    );
    card.appendChild(priceRow);

    // SVG Sparkline
    const chartWrap = el("div", "chart-wrap");
    chartWrap.appendChild(buildSparkline(item.chartPoints, isPos));
    const capText =
      item.chartSource === "gecko-24h"
        ? "24h OHLC (GeckoTerminal)"
        : item.chartSource === "deltas"
          ? `24h · 6h ${fmtPct(item.change6h)} · 1h ${fmtPct(item.change1h)} · 5m ${fmtPct(item.change5m)}`
          : "No recent chart points";
    chartWrap.appendChild(el("div", "chart-cap", capText));
    card.appendChild(chartWrap);

    // Stats grid
    const stats = el("div", "stats");
    for (const [k, v] of [
      ["MCap", fmtUsd(item.marketCap)],
      ["Liq", fmtUsd(item.liquidityUsd)],
      ["24h Vol", fmtUsd(item.volume24h)],
    ]) {
      const box = el("div", "stat");
      box.appendChild(el("div", "stat-k", k));
      box.appendChild(el("div", "stat-v", v));
      stats.appendChild(box);
    }
    card.appendChild(stats);

    // Compact DD pills (zero tab switch)
    const ddRow = el("div", "dd-row");
    const liqRatio =
      item.liquidityUsd && item.marketCap && item.marketCap > 0
        ? (item.liquidityUsd / item.marketCap) * 100
        : null;
    ddRow.appendChild(el("span", "dd-pill", `Age ${fmtAge(item.pairCreatedAt)}`));
    if (liqRatio !== null) {
      ddRow.appendChild(
        el("span", `dd-pill ${liqRatio >= 5 ? "ok" : "warn"}`, `Liq/MC ${liqRatio.toFixed(1)}%`),
      );
    }
    if (item.buys24h !== null || item.sells24h !== null) {
      ddRow.appendChild(
        el("span", "dd-pill", `24h ${fmtCompact(item.buys24h)}B/${fmtCompact(item.sells24h)}S`),
      );
    }
    card.appendChild(ddRow);

    // Multiple likely matches when hovering/clicking a $CASHTAG
    if (data.items.length > 1) {
      const list = el("div", "matches");
      list.appendChild(el("div", "matches-lbl", `Top ${data.items.length} Solana matches for $${data.query}`));
      data.items.forEach((m: TokenIntelItem, idx: number) => {
        const row = el("a", `match-row${idx === selectedIdx ? " active" : ""}`);
        row.href = m.tradeUrl;
        row.target = "_blank";
        row.rel = "noopener noreferrer";
        if (isSafeHttpsUrl(m.logoUrl)) {
          const im = document.createElement("img");
          im.className = "match-logo";
          im.src = m.logoUrl;
          im.alt = m.symbol;
          row.appendChild(im);
        } else {
          row.appendChild(el("div", "match-logo", ""));
        }
        const info = el("div", "match-info");
        info.appendChild(el("div", "match-sym", `$${m.symbol}`));
        info.appendChild(el("div", "match-sub", `${shortMint(m.mint)} · Liq ${fmtUsd(m.liquidityUsd)}`));
        row.appendChild(info);
        const right = el("div", "match-right");
        right.appendChild(el("div", "match-p", fmtPrice(m.priceUsd)));
        right.appendChild(el("div", "match-m", fmtPct(m.change24h)));
        row.appendChild(right);
        row.addEventListener("mouseenter", () => {
          renderIntel(anchorRect, data, idx);
        });
        list.appendChild(row);
      });
      card.appendChild(list);
    }

    // Inline in-tab Quick Swap & Lock (0 tab switch — opens Savings Wallet approval popup over current tab!)
    if (item.mint !== SOL_MINT) {
      const tradeBox = el("div", "trade-box");
      const PRESETS: Array<[string, string]> = [
        ["0.01", "10000000"],
        ["0.05", "50000000"],
        ["0.1", "100000000"],
        ["0.25", "250000000"],
      ];
      let selLamports = PRESETS[0][1];
      let selLabel = PRESETS[0][0];
      const amtRow = el("div", "amt-row");
      const qLine = el("div", "q-line");
      const qLeft = el("span", "", "Quoting route…");
      const qRight = el("span", "q-ok", "0.45% lock");
      qLine.appendChild(qLeft);
      qLine.appendChild(qRight);
      const swapBtn = el("button", "cta", `Swap ${selLabel} SOL → $${item.symbol}`);
      swapBtn.type = "button";
      swapBtn.style.width = "100%";
      swapBtn.style.marginTop = "6px";

      const refreshQuote = () => {
        qLeft.textContent = "Quoting…";
        qLeft.className = "";
        try {
          runtime.sendMessage(
            { type: "swig:quickQuote", outputMint: item.mint, amountLamports: selLamports },
            (resp: { ok?: boolean; route?: string; priceImpactPct?: number | null; error?: string } | undefined) => {
              if (runtime.lastError || !resp?.ok) {
                qLeft.textContent = resp?.error || "Route unavailable";
                qLeft.className = "q-err";
                return;
              }
              const imp = typeof resp.priceImpactPct === "number" ? ` · ${(resp.priceImpactPct * 100).toFixed(2)}% imp` : "";
              qLeft.textContent = `${resp.route || "JUP6"}${imp}`;
              qLeft.className = "q-ok";
            },
          );
        } catch {
          qLeft.textContent = "Quote offline";
        }
      };

      const btns: HTMLButtonElement[] = [];
      for (const [lbl, lam] of PRESETS) {
        const b = el("button", `amt-btn${lam === selLamports ? " active" : ""}`, `${lbl} SOL`);
        b.type = "button";
        b.addEventListener("click", (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          pinned = true;
          selLamports = lam;
          selLabel = lbl;
          btns.forEach((x) => x.classList.remove("active"));
          b.classList.add("active");
          swapBtn.textContent = `Swap ${selLabel} SOL → $${item.symbol}`;
          refreshQuote();
        });
        btns.push(b);
        amtRow.appendChild(b);
      }

      swapBtn.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        pinned = true;
        swapBtn.disabled = true;
        swapBtn.textContent = "Opening Savings Wallet…";
        try {
          runtime.sendMessage(
            { type: "swig:quickTrade", outputMint: item.mint, amountLamports: selLamports, inBps: 45 },
            (resp: { ok?: boolean; result?: { signature?: string; slot?: number; solscanUrl?: string }; error?: string } | undefined) => {
              swapBtn.disabled = false;
              const sig = resp?.result?.signature;
              if (resp?.ok && sig) {
                swapBtn.textContent = `Confirmed ✓ ${shortMint(sig)}`;
                qLeft.textContent = resp.result?.slot ? `Slot ${resp.result.slot.toLocaleString()}` : "On-chain";
                qLeft.className = "q-ok";
                const link = el("a", "ext", "Solscan ↗");
                link.href = resp.result?.solscanUrl || `https://solscan.io/tx/${sig}`;
                link.target = "_blank";
                link.rel = "noopener noreferrer";
                qRight.textContent = "";
                qRight.appendChild(link);
              } else {
                swapBtn.textContent = `Retry ${selLabel} SOL → $${item.symbol}`;
                qLeft.textContent = resp?.error || "Rejected";
                qLeft.className = "q-err";
              }
            },
          );
        } catch {
          swapBtn.disabled = false;
          swapBtn.textContent = `Swap ${selLabel} SOL → $${item.symbol}`;
        }
      });

      tradeBox.appendChild(amtRow);
      tradeBox.appendChild(qLine);
      tradeBox.appendChild(swapBtn);
      card.appendChild(tradeBox);
      refreshQuote();
    }

    // Secondary links (no tab switch forced)
    const ctaRow = el("div", "cta-row");
    const jupLink = el("a", "ext", "Full UI ↗");
    jupLink.href = item.tradeUrl;
    jupLink.target = "_blank";
    jupLink.rel = "noopener noreferrer";
    jupLink.style.flex = "1";
    ctaRow.appendChild(jupLink);
    if (isSafeHttpsUrl(item.dexScreenerUrl)) {
      const dexLink = el("a", "ext", "Dex ↗");
      dexLink.href = item.dexScreenerUrl;
      dexLink.target = "_blank";
      dexLink.rel = "noopener noreferrer";
      ctaRow.appendChild(dexLink);
    }
    const solscan = el("a", "ext", "Scan ↗");
    solscan.href = item.solscanUrl;
    solscan.target = "_blank";
    solscan.rel = "noopener noreferrer";
    ctaRow.appendChild(solscan);
    card.appendChild(ctaRow);

    positionCard(anchorRect);
  }

  function fetchIntel(mint?: string, symbol?: string): Promise<TokenIntelResponse> {
    const key = mint ? `m:${mint}` : `s:${(symbol ?? "").toUpperCase()}`;
    const hit = clientCache.get(key);
    if (hit && Date.now() - hit.ts < 30_000) return Promise.resolve(hit.data);
    return new Promise((resolve) => {
      try {
        runtime.sendMessage(
          { type: "swig:tokenIntel", mint, symbol },
          (resp: TokenIntelResponse | undefined) => {
            const err = runtime.lastError;
            if (err || !enabled || !resp?.items) {
              resolve({ ok: false, query: mint ?? symbol ?? "", kind: mint ? "mint" : "symbol", items: [], error: "Token lookup unavailable" });
              return;
            }
            clientCache.set(key, { ts: Date.now(), data: resp });
            resolve(resp);
          },
        );
      } catch {
        resolve({ ok: false, query: mint ?? symbol ?? "", kind: mint ? "mint" : "symbol", items: [], error: "Extension reloaded — refresh tab" });
      }
    });
  }

  function openCard(anchor: HTMLElement, mint?: string, symbol?: string, pin = false) {
    if (!enabled) return;
    const key = mint ? `m:${mint}` : `s:${(symbol ?? "").toUpperCase()}`;
    if (pin) pinned = true;
    activeKey = key;
    const rect = anchor.getBoundingClientRect();
    const card = ensurePopover();
    card.textContent = "";
    card.appendChild(el("div", "muted", `Loading ${mint ? shortMint(mint) : `$${symbol}`}…`));
    positionCard(rect);
    void fetchIntel(mint, symbol).then((data) => {
      if (activeKey === key) renderIntel(anchor.getBoundingClientRect(), data, 0);
    });
  }

  function attachHoverHandlers(a: HTMLAnchorElement, mint?: string, symbol?: string) {
    if (a.dataset.lpingBound === "1") return;
    a.dataset.lpingBound = "1";
    a.addEventListener("mouseenter", () => {
      if (!enabled) return;
      if (hideTimer) window.clearTimeout(hideTimer);
      if (showTimer) window.clearTimeout(showTimer);
      // Instant display (0ms if cached, 40ms intent buffer otherwise)
      const key = mint ? `m:${mint}` : `s:${(symbol ?? "").toUpperCase()}`;
      if (clientCache.has(key)) openCard(a, mint, symbol, false);
      else showTimer = window.setTimeout(() => openCard(a, mint, symbol, false), 40);
    });
    a.addEventListener("mouseleave", () => {
      if (showTimer) window.clearTimeout(showTimer);
      if (!pinned) scheduleHide();
    });
  }

  function scanRoot(root: ParentNode) {
    if (!enabled) return;
    // 1. Tag X/Twitter $cashtag ("moneything") links to supersede them
    if (isX && root.querySelectorAll) {
      const links = root.querySelectorAll<HTMLAnchorElement>('a[href*="cashtag_click"], a[href*="q=%24"]');
      for (const a of links) {
        if (a.dataset.lpingTicker) continue;
        const m = TICKER_FROM_HREF_RE.exec(a.getAttribute("href") ?? "");
        const ticker = m?.[1]?.toUpperCase();
        if (!ticker) continue;
        a.dataset.lpingTicker = ticker;
        const known = FAST_TICKER_MAP[ticker];
        linkTitles.set(a, a.getAttribute("title"));
        a.removeAttribute("title");
        attachHoverHandlers(a, undefined, ticker);
        // Warm cache in background so hovering $cashtag pops instantaneously!
        void fetchIntel(undefined, ticker);
        void known;
      }
    }

    // 2. Linkify bare Solana CAs anywhere in text nodes
    if (!document.createTreeWalker) return;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const parent = node.parentElement;
        if (!parent) return NodeFilter.FILTER_REJECT;
        if (parent.closest("[data-lping-ca], [data-sw-lping-popover], [contenteditable='true']")) {
          return NodeFilter.FILTER_REJECT;
        }
        if (SKIP_TAGS.has(parent.tagName)) return NodeFilter.FILTER_REJECT;
        const text = node.nodeValue ?? "";
        if (text.length < 32) return NodeFilter.FILTER_REJECT;
        BASE58_RE.lastIndex = 0;
        return BASE58_RE.test(text) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
      },
    });

    const targets: Text[] = [];
    const unknownCandidates = new Set<string>();
    let cur = walker.nextNode();
    let cap = 0;
    while (cur && cap < 200) {
      targets.push(cur as Text);
      cap++;
      cur = walker.nextNode();
    }

    // Pass 1: collect unverified base58 candidates & batch-precheck on-chain if SPL/Token-2022 mint!
    for (const textNode of targets) {
      const text = textNode.nodeValue ?? "";
      BASE58_RE.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = BASE58_RE.exec(text)) !== null) {
        const candidate = match[1];
        const start = match.index;
        const prevChar = start > 0 ? text[start - 1] : "";
        const nextChar = start + candidate.length < text.length ? text[start + candidate.length] : "";
        if (prevChar === "/" || prevChar === ":" || nextChar === "/" || !isValidSolMintCandidate(candidate)) {
          continue;
        }
        if (!mintVerdicts.has(candidate)) unknownCandidates.add(candidate);
      }
    }
    if (unknownCandidates.size > 0) {
      requestMintCheck(Array.from(unknownCandidates), scheduleScan);
    }

    // Pass 2: ONLY linkify addresses confirmed on-chain as SPL / Token-2022 Mint accounts!
    for (const textNode of targets) {
      const text = textNode.nodeValue ?? "";
      BASE58_RE.lastIndex = 0;
      const frag = document.createDocumentFragment();
      let lastIdx = 0;
      let changed = false;
      let match: RegExpExecArray | null;
      while ((match = BASE58_RE.exec(text)) !== null) {
        const candidate = match[1];
        const start = match.index;
        const prevChar = start > 0 ? text[start - 1] : "";
        const nextChar = start + candidate.length < text.length ? text[start + candidate.length] : "";
        if (
          prevChar === "/" ||
          prevChar === ":" ||
          nextChar === "/" ||
          !isValidSolMintCandidate(candidate) ||
          mintVerdicts.get(candidate) !== true
        ) {
          continue;
        }
        if (start > lastIdx) frag.appendChild(document.createTextNode(text.slice(lastIdx, start)));
        const a = document.createElement("a");
        a.href = tradeUrlForMint(candidate);
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        a.dataset.lpingCa = candidate;
        linkTitles.set(a, null);
        a.textContent = candidate;
        attachHoverHandlers(a, candidate, undefined);
        // Warm cache in background so hover is instant!
        void fetchIntel(candidate, undefined);
        frag.appendChild(a);
        lastIdx = start + candidate.length;
        changed = true;
      }
      if (changed) {
        if (lastIdx < text.length) frag.appendChild(document.createTextNode(text.slice(lastIdx)));
        textNode.replaceWith(frag);
      }
    }
  }

  function scheduleScan() {
    if (!enabled || scanTimer) return;
    scanTimer = window.setTimeout(() => {
      scanTimer = null;
      if (document.body) scanRoot(document.body);
    }, 260);
  }

  function start() {
    ensureStyle();
    if (document.body) scanRoot(document.body);
    if (!observer) {
      observer = new MutationObserver(() => scheduleScan());
      observer.observe(document.documentElement, { childList: true, subtree: true });
    }
  }

  function stop() {
    hidePopover(true);
    observer?.disconnect();
    observer = null;
    if (scanTimer) window.clearTimeout(scanTimer);
    scanTimer = null;
    injectedStyle?.remove();
    injectedStyle = null;
    popHost?.remove();
    popHost = popRoot = cardEl = null;
    mintVerdicts.clear();
    inflightChecks.clear();
    clientCache.clear();
    for (const anchor of document.querySelectorAll<HTMLAnchorElement>("a[data-lping-ca], a[data-lping-ticker]")) {
      if (!linkTitles.has(anchor)) continue;
      if (anchor.dataset.lpingCa) {
        anchor.replaceWith(document.createTextNode(anchor.textContent ?? ""));
      } else {
        const title = linkTitles.get(anchor);
        if (title != null && !anchor.hasAttribute("title")) anchor.title = title;
        delete anchor.dataset.lpingTicker;
      }
      linkTitles.delete(anchor);
    }
  }

  // Capture-phase click override on X $cashtag links so we supersede X's moneything!
  document.addEventListener(
    "click",
    (e: MouseEvent) => {
      if (!enabled || !isX || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey) return;
      const target = e.target as HTMLElement | null;
      if (target && popHost && (target === popHost || popHost.contains(target))) return;
      const anchor = target?.closest?.('a[data-lping-ticker]') as HTMLAnchorElement | null;
      if (anchor?.dataset.lpingTicker) {
        e.preventDefault();
        e.stopPropagation();
        const ticker = anchor.dataset.lpingTicker;
        openCard(anchor, undefined, ticker, true);
        return;
      }
      if (pinned) hidePopover(true);
    },
    true,
  );

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && pinned) hidePopover(true);
  });

  // If a revocation arrives during the initial read, the event takes priority.
  let changed = false;
  function applyPreference(value: unknown) {
    if (enabled === (value === true)) return;
    enabled = value === true;
    if (enabled) start();
    else stop();
  }
  try {
    extApi.storage.onChanged.addListener((changes, area) => {
      if (area !== "local" || !(CA_LINKS_STORAGE_KEY in changes)) return;
      changed = true;
      applyPreference(changes[CA_LINKS_STORAGE_KEY].newValue);
    });
    void extApi.storage.local.get(CA_LINKS_STORAGE_KEY).then((res) => {
      if (!changed) applyPreference(res[CA_LINKS_STORAGE_KEY]);
    }).catch(() => { if (!changed) applyPreference(false); });
  } catch {
    applyPreference(false);
  }
}
