// Universal Solana CA hyperlink + X $cashtag ("moneything") override + live hover chart popover.
// Default ON (toggleable in Modules -> "CA Links & Charts" via chrome.storage.local).
// Zero innerHTML, zero remote scripts, closed Shadow DOM so host CSS never collides.

import type { TokenIntelItem, TokenIntelResponse } from "../core/protocol.ts";
import { decodeBase58, SOL_MINT } from "../core/codec.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const extApi: typeof chrome = (globalThis as any).browser ?? (globalThis as any).chrome;

const CA_LINKS_STORAGE_KEY = "swig_lping_ca_links_v1";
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
  svg.setAttribute("viewBox", "0 0 252 60");
  svg.setAttribute("width", "100%");
  svg.setAttribute("height", "60");
  svg.style.display = "block";
  const color = positive ? "#A3E635" : "#F87171";

  if (!points || points.length < 2) {
    const line = document.createElementNS(SVG_NS, "line");
    line.setAttribute("x1", "0");
    line.setAttribute("y1", "30");
    line.setAttribute("x2", "252");
    line.setAttribute("y2", "30");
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
    const y = 54 - ((p - min) / span) * 48;
    return [x, y] as const;
  });

  const d = coords.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  const areaD = `${d} L252,60 L0,60 Z`;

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
  width: 280px;
  background: #0B0F15;
  color: #F3F6FA;
  border: 1px solid #263140;
  border-radius: 12px;
  padding: 12px;
  box-shadow: 0 18px 40px rgba(0, 0, 0, 0.58);
  font-family: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  font-size: 12px;
  line-height: 1.3;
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
.match-row { display: flex; align-items: center; gap: 7px; padding: 5px 7px; border-radius: 8px; border: 1px solid #1F2937; background: #101620; text-decoration: none; color: inherit; cursor: pointer; }
.match-row:hover, .match-row.active { border-color: #6B9423; background: #151E15; }
.match-logo { width: 18px; height: 18px; border-radius: 999px; object-fit: cover; flex-shrink: 0; background: #1E293B; }
.match-info { min-width: 0; flex: 1; }
.match-sym { font-weight: 700; font-size: 11.5px; color: #FFF; }
.match-sub { font-size: 9.5px; color: #7C899A; font-family: ui-monospace, SFMono-Regular, monospace; }
.match-right { text-align: right; font-variant-numeric: tabular-nums; }
.match-p { font-size: 11px; font-weight: 600; color: #E8EEF6; }
.match-m { font-size: 9.5px; color: #8A97A8; }
.cta-row { display: flex; gap: 6px; margin-top: 9px; align-items: center; }
.cta { flex: 1; display: inline-flex; align-items: center; justify-content: center; background: #A3E635; color: #091004; font-weight: 700; font-size: 12px; padding: 7px 10px; border-radius: 8px; text-decoration: none; }
.cta:hover { background: #BEF264; }
.ext { display: inline-flex; align-items: center; justify-content: center; padding: 7px 8px; border-radius: 8px; border: 1px solid #263140; color: #9FB0C3; font-size: 11px; text-decoration: none; }
.ext:hover { color: #FFFFFF; border-color: #475569; }
.muted { font-size: 11px; color: #7C899A; padding: 8px 0; text-align: center; }
`;

export function initCaLinkifier(): void {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  const host = window.location.hostname.toLowerCase();
  if (host === "lping.fun" || host.endsWith(".lping.fun")) return;
  if (!/^https?:$/i.test(window.location.protocol)) return;

  const isX = host === "x.com" || host.endsWith(".x.com") || host === "twitter.com" || host.endsWith(".twitter.com");
  let enabled = true;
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

  function ensureStyle() {
    if (injectedStyle) return;
    const st = document.createElement("style");
    st.setAttribute("data-sw-lping-style", "1");
    st.textContent = `
      a[data-lping-ca], a[data-lping-ticker] {
        text-decoration: underline dotted rgba(163,230,53,0.75) !important;
        text-underline-offset: 2px !important;
        cursor: pointer !important;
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
    const cw = 280;
    const ch = Math.max(card.offsetHeight || 220, 120);
    let left = rect.left;
    if (left + cw > window.innerWidth - 10) left = Math.max(10, window.innerWidth - cw - 10);
    let top = rect.bottom + 8;
    if (top + ch > window.innerHeight - 10 && rect.top - ch - 8 > 8) {
      top = rect.top - ch - 8;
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
    if (!data.ok || data.items.length === 0) {
      card.appendChild(el("div", "muted", data.error || "No Solana pool found on DexScreener"));
      if (data.kind === "mint") {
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

    // Primary CTA
    const ctaRow = el("div", "cta-row");
    const cta = el("a", "cta", `Trade $${item.symbol} →`);
    cta.href = item.tradeUrl;
    cta.target = "_blank";
    cta.rel = "noopener noreferrer";
    ctaRow.appendChild(cta);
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
        extApi.runtime.sendMessage(
          { type: "swig:tokenIntel", mint, symbol },
          (resp: TokenIntelResponse | undefined) => {
            const err = extApi.runtime.lastError;
            if (err || !resp) {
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
      showTimer = window.setTimeout(() => openCard(a, mint, symbol, false), 120);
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
        a.title = `Savings Wallet: hover/click for $${ticker} matches, chart & trade on jup.lping.fun`;
        attachHoverHandlers(a, undefined, ticker);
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
    let cur = walker.nextNode();
    let cap = 0;
    while (cur && cap < 200) {
      targets.push(cur as Text);
      cap++;
      cur = walker.nextNode();
    }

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
        // Skip URLs or longer tokens/signatures
        if (prevChar === "/" || prevChar === ":" || nextChar === "/" || !isValidSolMintCandidate(candidate)) {
          continue;
        }
        if (start > lastIdx) frag.appendChild(document.createTextNode(text.slice(lastIdx, start)));
        const a = document.createElement("a");
        a.href = tradeUrlForMint(candidate);
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        a.dataset.lpingCa = candidate;
        a.textContent = candidate;
        a.title = `Trade ${shortMint(candidate)} on jup.lping.fun (0.45% auto-save)`;
        attachHoverHandlers(a, candidate, undefined);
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

  // Read initial preference (DEFAULT ON!) and react live to toggles
  try {
    extApi.storage?.local?.get?.([CA_LINKS_STORAGE_KEY], (res: Record<string, unknown>) => {
      enabled = res?.[CA_LINKS_STORAGE_KEY] !== false;
      if (enabled) start();
    });
    extApi.storage?.onChanged?.addListener?.((changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area !== "local" || !(CA_LINKS_STORAGE_KEY in changes)) return;
      enabled = changes[CA_LINKS_STORAGE_KEY].newValue !== false;
      if (enabled) start();
      else stop();
    });
  } catch {
    start();
  }
}
