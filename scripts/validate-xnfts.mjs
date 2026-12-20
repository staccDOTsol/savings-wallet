#!/usr/bin/env node
// Strict validator for xnfts/registry.json (run in CI + pre-build).
// Checks: unique IDs, strict https:// origin, valid base58 32-byte pubkeys,
// safe hex accentColor, zero javascript:/data:text/html payloads, cap <= 5 SOL
// unless explicitly flagged via --allow-high-cap, and schema conformance.

import fs from "node:fs";
import path from "node:path";

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function decodeBase58(s, expectLen) {
  if (!s || typeof s !== "string") throw new Error("empty base58 string");
  let n = 0n;
  for (const c of s) {
    const v = B58.indexOf(c);
    if (v < 0) throw new Error(`invalid base58 char "${c}"`);
    n = n * 58n + BigInt(v);
  }
  const out = [];
  while (n > 0n) {
    out.unshift(Number(n & 0xffn));
    n >>= 8n;
  }
  for (const c of s) {
    if (c !== "1") break;
    out.unshift(0);
  }
  if (expectLen !== undefined && out.length !== expectLen) {
    throw new Error(`got ${out.length} bytes, expected ${expectLen}`);
  }
  return Uint8Array.from(out);
}

const ROOT = path.resolve(import.meta.dirname, "..");
const REGISTRY_PATH = path.join(ROOT, "xnfts/registry.json");
const MAX_DEFAULT_CAP_LAMPORTS = 5_000_000_000n; // 5 SOL
const VALID_CATEGORIES = new Set(["swap-lock", "lst", "games", "trading", "rpc", "tools"]);
const VALID_CHAINS = new Set(["solana", "evm", "multi"]);
const VALID_DURATIONS = new Set(["1h", "6h", "24h", "7d", "30d"]);
const VALID_STATUS = new Set(["prod", "wip"]);
const allowHighCap = process.argv.includes("--allow-high-cap");

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

function checkNoBadUri(value, label) {
  const s = String(value ?? "");
  assert(!/javascript:|data:text\/html|vbscript:/i.test(s), `${label}: forbidden URI scheme detected`);
}

function validatePubkey(pk, label) {
  assert(typeof pk === "string", `${label}: pubkey must be a string`);
  let bytes;
  try {
    bytes = decodeBase58(pk, 32);
  } catch (e) {
    throw new Error(`${label}: invalid base58 32-byte pubkey "${pk}" (${e.message})`);
  }
  assert(bytes.length === 32, `${label}: expected 32 decoded bytes`);
}

function main() {
  const raw = fs.readFileSync(REGISTRY_PATH, "utf8");
  const list = JSON.parse(raw);
  assert(Array.isArray(list) && list.length > 0, "registry.json must be a non-empty JSON array");

  const ids = new Set();
  const origins = new Set();
  let embeddableCount = 0;
  let verifiedCount = 0;

  for (let i = 0; i < list.length; i++) {
    const e = list[i];
    const ctx = `entry[${i}](${e?.id ?? "unknown"})`;

    assert(typeof e === "object" && e !== null && !Array.isArray(e), `${ctx}: must be object`);
    assert(/^[a-z0-9][a-z0-9-]{1,39}$/.test(e.id), `${ctx}: invalid id "${e.id}"`);
    assert(!ids.has(e.id), `${ctx}: duplicate id "${e.id}"`);
    ids.add(e.id);

    assert(typeof e.name === "string" && e.name.length >= 2 && e.name.length <= 48, `${ctx}: invalid name`);
    assert(typeof e.shortName === "string" && e.shortName.length >= 1 && e.shortName.length <= 16, `${ctx}: invalid shortName`);
    assert(typeof e.origin === "string" && /^https:\/\/[a-z0-9.-]+(?::[0-9]{1,5})?$/.test(e.origin), `${ctx}: origin must be bare https:// origin (got "${e.origin}")`);
    assert(!origins.has(e.origin), `${ctx}: duplicate origin "${e.origin}"`);
    origins.add(e.origin);
    checkNoBadUri(e.origin, `${ctx}.origin`);

    assert(typeof e.iconText === "string" && e.iconText.length >= 1 && e.iconText.length <= 4, `${ctx}: iconText must be 1-4 chars`);
    assert(typeof e.accentColor === "string" && /^#[0-9a-fA-F]{6}$/.test(e.accentColor), `${ctx}: invalid hex accentColor "${e.accentColor}"`);
    assert(VALID_CATEGORIES.has(e.category), `${ctx}: invalid category "${e.category}"`);
    assert(typeof e.embeddable === "boolean", `${ctx}: embeddable must be boolean`);
    if (e.embeddable) embeddableCount++;
    if (e.embedNote !== undefined) {
      assert(typeof e.embedNote === "string" && e.embedNote.length <= 120, `${ctx}: invalid embedNote`);
      checkNoBadUri(e.embedNote, `${ctx}.embedNote`);
    }

    assert(VALID_CHAINS.has(e.chain), `${ctx}: invalid chain "${e.chain}"`);
    assert(typeof e.verifiedPrograms === "boolean", `${ctx}: verifiedPrograms must be boolean`);
    assert(Array.isArray(e.programIds) && e.programIds.length <= 16, `${ctx}: invalid programIds`);
    assert(Array.isArray(e.programLabels) && e.programLabels.length === e.programIds.length, `${ctx}: programLabels length must match programIds length`);
    if (e.verifiedPrograms) {
      assert(e.programIds.length > 0, `${ctx}: verifiedPrograms=true requires >=1 programId`);
      verifiedCount++;
    }
    e.programIds.forEach((pid, j) => validatePubkey(pid, `${ctx}.programIds[${j}]`));
    if (e.destinationAllowlist !== undefined) {
      assert(Array.isArray(e.destinationAllowlist) && e.destinationAllowlist.length <= 8, `${ctx}: invalid destinationAllowlist`);
      e.destinationAllowlist.forEach((d, j) => validatePubkey(d, `${ctx}.destinationAllowlist[${j}]`));
    }

    assert(typeof e.solRecurringCapLamports === "string" && /^[0-9]+$/.test(e.solRecurringCapLamports), `${ctx}: solRecurringCapLamports must be decimal string`);
    const cap = BigInt(e.solRecurringCapLamports);
    if (!allowHighCap) {
      assert(cap <= MAX_DEFAULT_CAP_LAMPORTS, `${ctx}: cap ${cap} exceeds 5 SOL limit (use --allow-high-cap for manual review)`);
    }
    assert(typeof e.solRecurringCapUi === "string" && e.solRecurringCapUi.length >= 3 && e.solRecurringCapUi.length <= 32, `${ctx}: invalid solRecurringCapUi`);
    assert(VALID_DURATIONS.has(e.sessionDurationLabel), `${ctx}: invalid sessionDurationLabel "${e.sessionDurationLabel}"`);
    assert(typeof e.author === "string" && e.author.length >= 2 && e.author.length <= 40, `${ctx}: invalid author`);
    assert(typeof e.description === "string" && e.description.length >= 8 && e.description.length <= 160, `${ctx}: invalid description`);
    checkNoBadUri(e.description, `${ctx}.description`);
    assert(VALID_STATUS.has(e.status), `${ctx}: invalid status "${e.status}"`);
  }

  console.log(
    `[validate-xnfts] OK — ${list.length} apps (${embeddableCount} embeddable, ${list.length - embeddableCount} pop-out, ${verifiedCount} verified-program)`,
  );
}

try {
  main();
} catch (err) {
  console.error("[validate-xnfts] FAILED:", err instanceof Error ? err.message : err);
  process.exit(1);
}
