// Ouija Identity Collapse (Solana Ed25519 base58 <-> Tor v3 .onion),
// .stacc-default AllDomains / SNS domain resolver, and optional Tor config.
// Pure zero-dependency FIPS 202 SHA3-256 + RFC 4648 lowercase base32.
// Zero leaked RPC keys — uses user RPC with public mainnet fallbacks.

import {
  DEFAULT_RPC_URL,
  FALLBACK_RPC_URLS,
  concatBytes,
  decodeBase58,
  decodeBase64,
  encodeBase58,
  isValidPubkey,
  sha256,
  findProgramAddress,
} from "./codec.ts";
import { createDefaultStorage, type VaultStorage } from "./vault.ts";

export const DEFAULT_OUIJA_TLD = "stacc";
export const TOR_CONFIG_STORAGE_KEY = "swig_lping_tor_v1";

// Verified mainnet naming programs (confirmed executable at slot 483984489)
export const SNS_PROGRAM_ID = "namesLPneVptA9Z5rqUDD9tMTWEJwofgaYwp8cawRkX";
export const SNS_SOL_TLD_PARENT = "58PwtjSDuFHuUkYjH9BYnnQKHfwo9reZhC2zMJv9JPkx";
export const ALLDOMAINS_TLD_HOUSE_PROGRAM_ID = "TLDHkysf5pCnKsVA4gXpNvmy7psXLPEu4LAdDJthT9S";
export const ALLDOMAINS_ANS_PROGRAM_ID = "ALTNSZ46uaAUU7XUV6awvdorLGqAsPwa9shm7h4uP2FK";

export interface TorConfig {
  enabled: boolean;
  tor2webFallback: boolean;
  gateways: readonly string[];
  socksProxyHint: string;
}

export const DEFAULT_TOR_CONFIG: TorConfig = {
  enabled: false,
  tor2webFallback: false,
  gateways: ["onion.ws", "onion.pet", "onion.ly"],
  socksProxyHint: "socks5h://127.0.0.1:9050",
};

export interface OuijaResolution {
  domain: string;
  owner: string;
  onion: string;
  source: "alldomains" | "sns" | "direct-pubkey" | "direct-onion";
}

// --- Pure zero-dep FIPS 202 SHA3-256 (domain separator 0x06, NOT Keccak 0x01) ---
const MASK64 = 0xffffffffffffffffn;
const KECCAK_RC: readonly bigint[] = [
  0x0000000000000001n, 0x0000000000008082n, 0x800000000000808an, 0x8000000080008000n,
  0x000000000000808bn, 0x0000000080000001n, 0x8000000080008081n, 0x8000000000008009n,
  0x000000000000008an, 0x0000000000000088n, 0x0000000080008009n, 0x000000008000000an,
  0x000000008000808bn, 0x800000000000008bn, 0x8000000000008089n, 0x8000000000008003n,
  0x8000000000008002n, 0x8000000000000080n, 0x000000000000800an, 0x800000008000000an,
  0x8000000080008081n, 0x8000000000008080n, 0x0000000080000001n, 0x8000000080008008n,
];
const KECCAK_ROTC = [1, 3, 6, 10, 15, 21, 28, 36, 45, 55, 2, 14, 27, 41, 56, 8, 25, 43, 62, 18, 39, 61, 20, 44];
const KECCAK_PILN = [10, 7, 11, 17, 18, 3, 5, 16, 8, 21, 24, 4, 15, 23, 19, 13, 12, 2, 20, 14, 22, 9, 6, 1];

function rotl64(x: bigint, n: number): bigint {
  return ((x << BigInt(n)) | (x >> BigInt(64 - n))) & MASK64;
}

function keccakF1600(st: bigint[]): void {
  const bc = new Array<bigint>(5);
  for (let round = 0; round < 24; round++) {
    // Theta
    for (let i = 0; i < 5; i++) {
      bc[i] = st[i] ^ st[i + 5] ^ st[i + 10] ^ st[i + 15] ^ st[i + 20];
    }
    for (let i = 0; i < 5; i++) {
      const t = bc[(i + 4) % 5] ^ rotl64(bc[(i + 1) % 5], 1);
      for (let j = 0; j < 25; j += 5) st[j + i] ^= t;
    }
    // Rho + Pi
    let t = st[1];
    for (let i = 0; i < 24; i++) {
      const j = KECCAK_PILN[i];
      bc[0] = st[j];
      st[j] = rotl64(t, KECCAK_ROTC[i]);
      t = bc[0];
    }
    // Chi
    for (let j = 0; j < 25; j += 5) {
      for (let i = 0; i < 5; i++) bc[i] = st[j + i];
      for (let i = 0; i < 5; i++) {
        st[j + i] ^= (~bc[(i + 1) % 5] & MASK64) & bc[(i + 2) % 5];
      }
    }
    // Iota
    st[0] ^= KECCAK_RC[round];
  }
}

export function sha3_256(msg: Uint8Array): Uint8Array {
  const rate = 136; // (1600 - 2*256) / 8
  const paddedLen = Math.ceil((msg.length + 1) / rate) * rate;
  const padded = new Uint8Array(paddedLen);
  padded.set(msg);
  padded[msg.length] ^= 0x06; // FIPS 202 SHA3 domain separator
  padded[paddedLen - 1] ^= 0x80;

  const st = new Array<bigint>(25).fill(0n);
  for (let off = 0; off < paddedLen; off += rate) {
    for (let i = 0; i < rate / 8; i++) {
      let lane = 0n;
      const base = off + i * 8;
      for (let b = 0; b < 8; b++) {
        lane |= BigInt(padded[base + b]) << BigInt(8 * b);
      }
      st[i] ^= lane;
    }
    keccakF1600(st);
  }

  const out = new Uint8Array(32);
  for (let i = 0; i < 4; i++) {
    let lane = st[i];
    for (let b = 0; b < 8; b++) {
      out[i * 8 + b] = Number(lane & 0xffn);
      lane >>= 8n;
    }
  }
  return out;
}

// --- RFC 4648 lowercase base32 ---
const B32 = "abcdefghijklmnopqrstuvwxyz234567";

function encodeBase32(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    value = (value << 8) | bytes[i];
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 0x1f];
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += B32[(value << (5 - bits)) & 0x1f];
  }
  return out;
}

function decodeBase32(str: string): Uint8Array {
  const clean = str.toLowerCase().replace(/=+$/g, "");
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = B32.indexOf(ch);
    if (idx < 0) throw new Error(`Invalid base32 char "${ch}" in .onion address`);
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Uint8Array.from(out);
}

const ONION_CHECKSUM_PREFIX = new TextEncoder().encode(".onion checksum");
const ONION_VERSION = 0x03;

export function pubkeyToOnion(pubkey32: Uint8Array): string {
  if (pubkey32.length !== 32) {
    throw new Error(`Expected 32-byte Ed25519 public key, got ${pubkey32.length} bytes`);
  }
  const checksum = sha3_256(concatBytes([ONION_CHECKSUM_PREFIX, pubkey32, Uint8Array.of(ONION_VERSION)])).subarray(0, 2);
  const combined = concatBytes([pubkey32, checksum, Uint8Array.of(ONION_VERSION)]);
  return `${encodeBase32(combined)}.onion`;
}

export function solanaToOnion(address: string): string {
  return pubkeyToOnion(decodeBase58(address.trim(), 32));
}

export function onionToPubkey(onion: string): string {
  let clean = onion.trim().toLowerCase();
  clean = clean.replace(/^https?:\/\//, "").split("/")[0].split("?")[0].split("#")[0];
  if (clean.endsWith(".onion")) clean = clean.slice(0, -6);
  if (clean.length !== 56) {
    throw new Error(`Invalid v3 .onion length: expected 56 base32 chars, got ${clean.length}`);
  }
  const decoded = decodeBase32(clean);
  if (decoded.length !== 35) {
    throw new Error(`Invalid v3 .onion decoded length: expected 35 bytes, got ${decoded.length}`);
  }
  const pubkey32 = decoded.subarray(0, 32);
  const checksum = decoded.subarray(32, 34);
  const version = decoded[34];
  if (version !== ONION_VERSION) {
    throw new Error(`Unsupported .onion version 0x${version.toString(16)} (expected 0x03)`);
  }
  const expected = sha3_256(concatBytes([ONION_CHECKSUM_PREFIX, pubkey32, Uint8Array.of(ONION_VERSION)])).subarray(0, 2);
  if (checksum[0] !== expected[0] || checksum[1] !== expected[1]) {
    throw new Error("Invalid v3 .onion checksum");
  }
  return encodeBase58(pubkey32);
}

export function normalizeDomain(raw: string, defaultTld: string = DEFAULT_OUIJA_TLD): string {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) throw new Error("Domain or address is empty");
  // Reject control chars / dangerous URI schemes
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) throw new Error("Invalid control characters in domain");
  if (/^(javascript|data|vbscript):/i.test(trimmed)) throw new Error("Forbidden URI scheme");

  let s = trimmed.replace(/^https?:\/\//i, "").split("/")[0].split("?")[0].split("#")[0].toLowerCase();
  s = s.replace(/\.+$/, "");
  if (!s) throw new Error("Invalid empty domain");
  if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)*$/.test(s)) {
    throw new Error(`Invalid domain characters in "${s}"`);
  }
  if (!s.includes(".")) {
    const tld = defaultTld.replace(/^\.+/, "").toLowerCase();
    return `${s}.${tld}`;
  }
  return s;
}

export function onionHttpUrl(onion: string, cfg: TorConfig = DEFAULT_TOR_CONFIG): string | null {
  const clean = onion.trim().toLowerCase().replace(/^https?:\/\//, "").split("/")[0];
  if (cfg.enabled) return `http://${clean}`;
  if (cfg.tor2webFallback && cfg.gateways.length > 0) {
    return `https://${clean}.${cfg.gateways[0]}`;
  }
  return null;
}

async function rpcGetAccount(
  rpcUrl: string,
  address: string,
  dataSlice?: { offset: number; length: number },
): Promise<{ owner: string; data: Uint8Array } | null> {
  const urls = Array.from(new Set([rpcUrl, ...FALLBACK_RPC_URLS]));
  let lastErr: unknown = null;
  for (const url of urls) {
    try {
      const cfg: Record<string, unknown> = { encoding: "base64", commitment: "confirmed" };
      if (dataSlice) cfg.dataSlice = dataSlice;
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getAccountInfo", params: [address, cfg] }),
      });
      const json = (await res.json()) as {
        result?: { value?: { owner: string; data: [string, string] } | null };
        error?: { message?: string };
      };
      if (!res.ok || json.error) throw new Error(json.error?.message || `RPC ${res.status}`);
      const val = json.result?.value;
      if (!val) return null;
      return { owner: val.owner, data: decodeBase64(val.data[0] ?? "") };
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

const TE = new TextEncoder();
const ZERO_32 = new Uint8Array(32);

export async function resolveDomainToOnion(
  raw: string,
  rpcUrl: string = DEFAULT_RPC_URL,
  defaultTld: string = DEFAULT_OUIJA_TLD,
): Promise<OuijaResolution> {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error("Enter a domain (.stacc default, .bonk, .sol, etc.), Solana pubkey, or .onion address");

  // 1. Direct base58 Solana pubkey
  if (isValidPubkey(trimmed)) {
    return {
      domain: trimmed,
      owner: trimmed,
      onion: solanaToOnion(trimmed),
      source: "direct-pubkey",
    };
  }

  // 2. Direct Tor v3 .onion address
  if (/\.onion(?:\/|$|\?|#)/i.test(trimmed)) {
    const owner = onionToPubkey(trimmed);
    const onion = pubkeyToOnion(decodeBase58(owner, 32));
    return {
      domain: onion,
      owner,
      onion,
      source: "direct-onion",
    };
  }

  // 3. Domain normalization (user's default TLD, defaults to .stacc)
  const domain = normalizeDomain(trimmed, defaultTld);
  const parts = domain.split(".");
  if (parts.length < 2) throw new Error(`Invalid domain "${domain}"`);
  const tld = parts[parts.length - 1];
  const label = parts.slice(0, -1).join(".");

  // 3a. Bonfida SNS (.sol)
  if (tld === "sol") {
    const hashed = sha256(TE.encode(`SPL Name Service${label}`));
    const [pda] = findProgramAddress(
      [hashed, ZERO_32, decodeBase58(SNS_SOL_TLD_PARENT, 32)],
      decodeBase58(SNS_PROGRAM_ID, 32),
    );
    const acc = await rpcGetAccount(rpcUrl, encodeBase58(pda), { offset: 0, length: 96 });
    if (!acc || acc.data.length < 64) {
      throw new Error(`Domain "${domain}" is not registered on SNS`);
    }
    const owner = encodeBase58(acc.data.subarray(32, 64));
    return {
      domain,
      owner,
      onion: solanaToOnion(owner),
      source: "sns",
    };
  }

  // 3b. AllDomains (.stacc, .bonk, .abc, etc.)
  // Verified live on mainnet: tldHouse["tld_house", "."+tld] -> bytes[72..104] = parentNameAccount -> ANS PDA
  const [tldHouse] = findProgramAddress(
    [TE.encode("tld_house"), TE.encode(`.${tld}`)],
    decodeBase58(ALLDOMAINS_TLD_HOUSE_PROGRAM_ID, 32),
  );
  const houseAcc = await rpcGetAccount(rpcUrl, encodeBase58(tldHouse), { offset: 72, length: 32 });
  if (!houseAcc || houseAcc.data.length < 32) {
    throw new Error(`TLD ".${tld}" not found on AllDomains`);
  }
  const parentName = houseAcc.data.subarray(0, 32);
  const hashed = sha256(TE.encode(`ALT Name Service${label}`));
  const [namePda] = findProgramAddress(
    [hashed, ZERO_32, parentName],
    decodeBase58(ALLDOMAINS_ANS_PROGRAM_ID, 32),
  );
  const nameAcc = await rpcGetAccount(rpcUrl, encodeBase58(namePda), { offset: 0, length: 64 });
  if (!nameAcc || nameAcc.data.length < 64) {
    throw new Error(`Domain "${domain}" is not registered on AllDomains`);
  }
  const owner = encodeBase58(nameAcc.data.subarray(32, 64));
  return {
    domain,
    owner,
    onion: solanaToOnion(owner),
    source: "alldomains",
  };
}

export async function loadTorConfig(storage: VaultStorage = createDefaultStorage()): Promise<TorConfig> {
  try {
    const raw = await storage.getItem(TOR_CONFIG_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_TOR_CONFIG, gateways: [...DEFAULT_TOR_CONFIG.gateways] };
    const p = JSON.parse(raw) as Partial<TorConfig>;
    return {
      enabled: Boolean(p.enabled),
      tor2webFallback: Boolean(p.tor2webFallback),
      gateways: Array.isArray(p.gateways) && p.gateways.length > 0 ? p.gateways : [...DEFAULT_TOR_CONFIG.gateways],
      socksProxyHint: typeof p.socksProxyHint === "string" && p.socksProxyHint.startsWith("socks")
        ? p.socksProxyHint
        : DEFAULT_TOR_CONFIG.socksProxyHint,
    };
  } catch {
    return { ...DEFAULT_TOR_CONFIG, gateways: [...DEFAULT_TOR_CONFIG.gateways] };
  }
}

export async function saveTorConfig(
  cfg: TorConfig,
  storage: VaultStorage = createDefaultStorage(),
): Promise<TorConfig> {
  await storage.setItem(TOR_CONFIG_STORAGE_KEY, JSON.stringify(cfg));
  return cfg;
}
