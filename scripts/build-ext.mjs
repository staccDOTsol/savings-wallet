// Build BOTH Chromium (Chrome + Brave) AND Firefox MV3 browser extensions
// from the exact same src/extension/* codebase + popup bundle from dist-ext/.
// Outputs:
//   - dist-ext/          (Chromium MV3 unpacked + popup assets)
//   - dist-ext-chrome/   (Chromium MV3 unpacked standalone)
//   - dist-ext-firefox/  (Firefox MV3 add-on standalone, Gecko 128+)
//   - public/swig-lping-wallet-{chrome-brave-mv3,firefox-mv3,mv3}.zip (+ copied to dist-pwa/)

import { build } from "esbuild";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const ROOT = path.resolve(import.meta.dirname, "..");
const DIST_EXT = path.join(ROOT, "dist-ext");
const DIST_CHROME = path.join(ROOT, "dist-ext-chrome");
const DIST_FIREFOX = path.join(ROOT, "dist-ext-firefox");
const PUBLIC_DIR = path.join(ROOT, "public");
const DIST_PWA = path.join(ROOT, "dist-pwa");

// --- Pure Node PNG generator for crisp #0A0D12 + #A3E635 rounded icon ---
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[i] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const body = Buffer.concat([typeBuf, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}
function renderIconPng(size) {
  const raw = Buffer.alloc(size * (1 + size * 4));
  const bg = [0x0a, 0x0d, 0x12, 0xff];
  const lime = [0xa3, 0xe6, 0x35, 0xff];
  const bright = [0xbe, 0xf2, 0x64, 0xff];
  const border = [0x22, 0x2a, 0x35, 0xff];
  const r = size * 0.22;

  for (let y = 0; y < size; y++) {
    const rowOff = y * (1 + size * 4);
    raw[rowOff] = 0; // filter: None
    for (let x = 0; x < size; x++) {
      const cx = x + 0.5;
      const cy = y + 0.5;
      const px = rowOff + 1 + x * 4;
      // Rounded square SDF
      const qx = Math.max(Math.abs(cx - size / 2) - (size / 2 - r), 0);
      const qy = Math.max(Math.abs(cy - size / 2) - (size / 2 - r), 0);
      const dist = Math.hypot(qx, qy) - r;
      if (dist > 0.5) {
        raw[px] = 0; raw[px + 1] = 0; raw[px + 2] = 0; raw[px + 3] = 0;
        continue;
      }
      let col = dist > -Math.max(1, size * 0.04) ? border : bg;

      const u = cx / size;
      const v = cy / size;
      // Two stacked slanted lime bars (Swig smart vault glyph)
      const inTop = v >= 0.30 && v <= 0.44 && u >= 0.22 + (v - 0.30) * 0.45 && u <= 0.78 - (v - 0.30) * 0.45;
      const inBot = v >= 0.52 && v <= 0.68 && u >= 0.28 + (v - 0.52) * 0.40 && u <= 0.72 - (v - 0.52) * 0.40;
      const inDot = Math.hypot(u - 0.74, v - 0.24) <= 0.075;
      if (inTop || inBot) col = lime;
      if (inDot) col = bright;

      raw[px] = col[0]; raw[px + 1] = col[1]; raw[px + 2] = col[2]; raw[px + 3] = col[3];
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", zlib.deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function makeBaseManifest() {
  return {
    manifest_version: 3,
    name: "Savings Wallet",
    short_name: "Savings",
    version: JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version,
    description:
      "Non-custodial Solana wallet with TransactionV1 (0x81), pre-sign sim, xNFT launcher, and AllDomains/SNS/Tor tools.",
    permissions: ["storage"],
    host_permissions: ["https://*/*", "http://localhost/*", "http://127.0.0.1/*"],
    action: {
      default_title: "Savings Wallet",
      default_popup: "popup.html",
      default_icon: {
        16: "icons/icon-16.png",
        32: "icons/icon-32.png",
        48: "icons/icon-48.png",
        128: "icons/icon-128.png",
      },
    },
    icons: {
      16: "icons/icon-16.png",
      32: "icons/icon-32.png",
      48: "icons/icon-48.png",
      128: "icons/icon-128.png",
    },
    content_scripts: [
      {
        matches: ["https://*/*", "http://localhost/*", "http://127.0.0.1/*"],
        js: ["content.js"],
        run_at: "document_start",
        all_frames: true,
      },
    ],
    web_accessible_resources: [
      {
        resources: ["inpage.js"],
        matches: ["https://*/*", "http://localhost/*", "http://127.0.0.1/*"],
      },
    ],
    content_security_policy: {
      extension_pages: "script-src 'self'; object-src 'self'; frame-src https:;",
    },
  };
}

function collectFiles(rootDir, shouldExclude, relPrefix = "", out = []) {
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    const abs = path.join(rootDir, entry.name);
    if (shouldExclude?.(rel, entry.isDirectory())) continue;
    if (entry.isDirectory()) collectFiles(abs, shouldExclude, rel, out);
    else if (entry.isFile()) out.push({ rel, abs });
  }
  return out;
}

// Pure-Node deterministic ZIP writer (no external `zip` binary required).
function writeZip(rootDir, outPath, shouldExclude) {
  const files = collectFiles(rootDir, shouldExclude).sort((a, b) =>
    a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0,
  );
  // Fixed DOS timestamp: 2026-01-01 00:00:00
  const DOS_TIME = 0x0000;
  const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1;
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const file of files) {
    const nameBuf = Buffer.from(file.rel, "utf8");
    const raw = fs.readFileSync(file.abs);
    const deflated = zlib.deflateRawSync(raw, { level: 9 });
    const useDeflate = deflated.length < raw.length;
    const payload = useDeflate ? deflated : raw;
    const method = useDeflate ? 8 : 0;
    const crc = crc32(raw);

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    nameBuf.copy(local, 30);
    localParts.push(local, payload);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x0314, 4); // version made by: Unix, 2.0
    central.writeUInt16LE(20, 6); // version needed
    central.writeUInt16LE(0x0800, 8); // UTF-8 filename flag
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(DOS_TIME, 12);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(payload.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);
    centralParts.push(central);

    offset += local.length + payload.length;
  }

  const centralSize = centralParts.reduce((s, b) => s + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  fs.writeFileSync(outPath, Buffer.concat([...localParts, ...centralParts, eocd]));
}

const EXCLUDED_SOURCE_DIRS = new Set([
  "node_modules",
  "dist-pwa",
  "dist-ext",
  "dist-ext-chrome",
  "dist-ext-firefox",
  "dist-worker",
  ".wrangler",
  ".git",
  "store-assets",
]);

function shouldExcludeSource(rel, isDir) {
  const base = path.posix.basename(rel);
  // A linked worktree has a .git file containing an absolute path.
  if (base === ".git" || (isDir && EXCLUDED_SOURCE_DIRS.has(base))) return true;
  if (base === ".DS_Store" || base.startsWith(".env") || base.endsWith(".log")) return true;
  if (!isDir && /^public\/[^/]+\.zip$/i.test(rel)) return true;
  return false;
}

function copyDirRecursive(src, dest) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDirRecursive(s, d);
    else fs.copyFileSync(s, d);
  }
}

async function main() {
  const popupHtmlPath = path.join(DIST_EXT, "popup.html");
  if (!fs.existsSync(popupHtmlPath)) {
    throw new Error("dist-ext/popup.html missing — run `npm run build:popup` before `npm run build:ext`");
  }
  // Remove stale hashed popup-*.js / popup-*.css from prior builds (emptyOutDir: false)
  const popupHtml = fs.readFileSync(popupHtmlPath, "utf8");
  const assetsDir = path.join(DIST_EXT, "assets");
  if (fs.existsSync(assetsDir)) {
    for (const f of fs.readdirSync(assetsDir)) {
      if (!popupHtml.includes(f)) {
        fs.rmSync(path.join(assetsDir, f), { force: true });
      }
    }
  }

  fs.copyFileSync(path.join(ROOT, "THIRD-PARTY-NOTICES.txt"), path.join(DIST_EXT, "THIRD-PARTY-NOTICES.txt"));

  // Generate icons inside dist-ext/icons/
  const iconDir = path.join(DIST_EXT, "icons");
  fs.mkdirSync(iconDir, { recursive: true });
  for (const sz of [16, 32, 48, 128]) {
    fs.writeFileSync(path.join(iconDir, `icon-${sz}.png`), renderIconPng(sz));
  }

  // Shared esbuild options for browser extension bundles
  const common = {
    bundle: true,
    platform: "browser",
    target: ["chrome120", "firefox128"],
    minify: true,
    sourcemap: false,
    logLevel: "warning",
    define: {
      "process.env.NODE_ENV": '"production"',
      global: "globalThis",
    },
  };

  // 1. Inpage (IIFE — synchronous MAIN world injection)
  await build({
    ...common,
    entryPoints: [path.join(ROOT, "src/extension/inpage.ts")],
    format: "iife",
    outfile: path.join(DIST_EXT, "inpage.js"),
  });

  // 2. Content script (IIFE — runs isolated at document_start)
  await build({
    ...common,
    entryPoints: [path.join(ROOT, "src/extension/content.ts")],
    format: "iife",
    outfile: path.join(DIST_EXT, "content.js"),
  });

  // 3. Chrome / Brave MV3 service worker (ESM)
  await build({
    ...common,
    entryPoints: [path.join(ROOT, "src/extension/background.ts")],
    format: "esm",
    outfile: path.join(DIST_EXT, "background.js"),
  });

  // Copy open xNFT registry, Coral manifests, & dev PR kit into public/xnfts/ (served by Worker + PWA) and dist-ext/
  const xnftsSrc = path.join(ROOT, "xnfts");
  if (fs.existsSync(xnftsSrc)) {
    const copyList = [
      "registry.json",
      "xnft.schema.json",
      "CONTRIBUTING.md",
      path.join("templates", "example-xnft.json"),
    ];
    const manifestsDir = path.join(xnftsSrc, "manifests");
    if (fs.existsSync(manifestsDir)) {
      for (const f of fs.readdirSync(manifestsDir)) {
        if (f.endsWith(".json")) copyList.push(path.join("manifests", f));
      }
    }
    for (const rel of copyList) {
      const s = path.join(xnftsSrc, rel);
      if (!fs.existsSync(s)) continue;
      for (const base of [path.join(PUBLIC_DIR, "xnfts"), path.join(DIST_EXT, "xnfts")]) {
        const d = path.join(base, rel);
        fs.mkdirSync(path.dirname(d), { recursive: true });
        fs.copyFileSync(s, d);
      }
      if (fs.existsSync(DIST_PWA)) {
        const d = path.join(DIST_PWA, "xnfts", rel);
        fs.mkdirSync(path.dirname(d), { recursive: true });
        fs.copyFileSync(s, d);
      }
    }
  }

  // Copy crisp SVG favicon into dist-ext/ if present
  const favSrc = path.join(PUBLIC_DIR, "favicon.svg");
  if (fs.existsSync(favSrc)) {
    fs.copyFileSync(favSrc, path.join(DIST_EXT, "favicon.svg"));
  }

  // Prepare Chrome/Brave manifest inside dist-ext/
  const baseChrome = makeBaseManifest();
  const chromeManifest = {
    ...baseChrome,
    permissions: [...baseChrome.permissions, "sidePanel"],
    side_panel: {
      default_path: "popup.html?view=sidepanel",
    },
    background: {
      service_worker: "background.js",
      type: "module",
    },
  };
  fs.writeFileSync(path.join(DIST_EXT, "manifest.json"), JSON.stringify(chromeManifest, null, 2) + "\n");

  // Copy standalone dist-ext-chrome/
  fs.rmSync(DIST_CHROME, { recursive: true, force: true });
  copyDirRecursive(DIST_EXT, DIST_CHROME);

  // Build standalone dist-ext-firefox/ (background.scripts + gecko settings + IIFE background.js)
  fs.rmSync(DIST_FIREFOX, { recursive: true, force: true });
  copyDirRecursive(DIST_EXT, DIST_FIREFOX);
  await build({
    ...common,
    entryPoints: [path.join(ROOT, "src/extension/background.ts")],
    format: "iife",
    outfile: path.join(DIST_FIREFOX, "background.js"),
  });
  const firefoxManifest = {
    ...makeBaseManifest(),
    sidebar_action: {
      default_panel: "popup.html?view=sidepanel",
      default_title: "Savings Wallet",
      default_icon: {
        16: "icons/icon-16.png",
        32: "icons/icon-32.png",
        48: "icons/icon-48.png",
        128: "icons/icon-128.png",
      },
    },
    background: {
      scripts: ["background.js"],
    },
    browser_specific_settings: {
      gecko: {
        id: "swig-wallet@lping.fun",
        strict_min_version: "140.0",
        data_collection_permissions: {
          required: ["financialAndPaymentInfo"],
          optional: ["websiteContent"],
        },
      },
      gecko_android: {
        strict_min_version: "142.0",
      },
    },
  };
  fs.writeFileSync(path.join(DIST_FIREFOX, "manifest.json"), JSON.stringify(firefoxManifest, null, 2) + "\n");

  // Emit distributable zip archives to public/ and dist-pwa/ (if built)
  fs.mkdirSync(PUBLIC_DIR, { recursive: true });
  const chromeZip = path.join(PUBLIC_DIR, "swig-lping-wallet-chrome-brave-mv3.zip");
  const firefoxZip = path.join(PUBLIC_DIR, "swig-lping-wallet-firefox-mv3.zip");
  const aliasZip = path.join(PUBLIC_DIR, "swig-lping-wallet-mv3.zip");
  for (const z of [chromeZip, firefoxZip, aliasZip]) fs.rmSync(z, { force: true });

  writeZip(DIST_CHROME, chromeZip);
  writeZip(DIST_FIREFOX, firefoxZip);
  fs.copyFileSync(chromeZip, aliasZip);

  // Emit clean reproducible source archive for Mozilla AMO review (excludes node_modules, dist*, zips, secrets)
  const sourceZip = path.join(PUBLIC_DIR, "swig-lping-wallet-source.zip");
  fs.rmSync(sourceZip, { force: true });
  writeZip(ROOT, sourceZip, shouldExcludeSource);

  if (fs.existsSync(DIST_PWA)) {
    fs.copyFileSync(chromeZip, path.join(DIST_PWA, "swig-lping-wallet-chrome-brave-mv3.zip"));
    fs.copyFileSync(firefoxZip, path.join(DIST_PWA, "swig-lping-wallet-firefox-mv3.zip"));
    fs.copyFileSync(aliasZip, path.join(DIST_PWA, "swig-lping-wallet-mv3.zip"));
    fs.copyFileSync(sourceZip, path.join(DIST_PWA, "swig-lping-wallet-source.zip"));
  }

  const stat = (p) => `${(fs.statSync(p).size / 1024).toFixed(1)} KB`;
  console.log(
    `[build-ext] Chrome/Brave MV3: dist-ext-chrome/ + ${path.basename(chromeZip)} (${stat(chromeZip)})`,
  );
  console.log(
    `[build-ext] Firefox MV3:      dist-ext-firefox/ + ${path.basename(firefoxZip)} (${stat(firefoxZip)})`,
  );
  console.log(
    `[build-ext] AMO source zip:   ${path.basename(sourceZip)} (${stat(sourceZip)})`,
  );
  console.log(
    `[build-ext] Bundles: inpage=${stat(path.join(DIST_EXT, "inpage.js"))}, content=${stat(path.join(DIST_EXT, "content.js"))}, bg-chrome=${stat(path.join(DIST_EXT, "background.js"))}, bg-ff=${stat(path.join(DIST_FIREFOX, "background.js"))}`,
  );
}

main().catch((err) => {
  console.error("[build-ext] FAILED:", err);
  process.exit(1);
});
