// BIP-39 seed phrase generation/validation (@scure/bip39 2.5.0, pure JS, zero native deps)
// + SLIP-0010 Ed25519 HD derivation via Web Crypto HMAC-SHA512 (m/44'/501'/<index>'/0').
// Matches Phantom, Solflare, Backpack, and Solana CLI derivation byte-for-byte.

import { Keypair } from "@solana/web3.js";
import { generateMnemonic, mnemonicToSeed, validateMnemonic } from "@scure/bip39";
import { wordlist as englishWordlist } from "@scure/bip39/wordlists/english.js";

const ED25519_SEED_KEY = new TextEncoder().encode("ed25519 seed");
const HARDENED_OFFSET = 0x80000000;

export function normalizeSeedPhrase(input: string): string {
  return input
    .normalize("NFKD")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

export function generateSeedPhrase(strength: 128 | 256 = 128): string {
  return generateMnemonic(englishWordlist, strength);
}

export function countSeedWords(input: string): number {
  const norm = normalizeSeedPhrase(input);
  return norm ? norm.split(" ").length : 0;
}

export function isValidSeedPhrase(input: string): boolean {
  const norm = normalizeSeedPhrase(input);
  if (!norm) return false;
  const words = norm.split(" ");
  if (words.length !== 12 && words.length !== 15 && words.length !== 18 && words.length !== 21 && words.length !== 24) {
    return false;
  }
  return validateMnemonic(norm, englishWordlist);
}

async function hmacSha512(keyBytes: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error("Web Crypto API (HMAC-SHA512) is unavailable in this environment");
  }
  const key = await subtle.importKey(
    "raw",
    keyBytes as BufferSource,
    { name: "HMAC", hash: "SHA-512" },
    false,
    ["sign"],
  );
  const sig = await subtle.sign("HMAC", key, data as BufferSource);
  return new Uint8Array(sig);
}

function u32be(n: number): Uint8Array {
  return Uint8Array.of((n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff);
}

export function solanaDerivationPath(accountIndex = 0): string {
  if (!Number.isInteger(accountIndex) || accountIndex < 0) {
    throw new RangeError(`Invalid account index: ${accountIndex}`);
  }
  return `m/44'/501'/${accountIndex}'/0'`;
}

/**
 * Derive an Ed25519 Solana keypair via SLIP-0010 from a 64-byte BIP-39 seed.
 * Path: `m/44'/501'/<accountIndex>'/0'` (hardened-only per SLIP-0010 Ed25519 spec).
 */
export async function deriveEd25519FromSeed(seed: Uint8Array, accountIndex = 0): Promise<Keypair> {
  if (seed.length !== 64) throw new Error(`Expected 64-byte BIP-39 seed, got ${seed.length}`);
  const master = await hmacSha512(ED25519_SEED_KEY, seed);
  let key = master.subarray(0, 32);
  let chainCode = master.subarray(32, 64);
  const segments = [44, 501, accountIndex, 0];
  for (const seg of segments) {
    const data = new Uint8Array(1 + 32 + 4);
    data[0] = 0x00;
    data.set(key, 1);
    data.set(u32be((seg | HARDENED_OFFSET) >>> 0), 33);
    const derived = await hmacSha512(chainCode, data);
    key = derived.subarray(0, 32);
    chainCode = derived.subarray(32, 64);
  }
  return Keypair.fromSeed(Uint8Array.from(key));
}

export async function deriveSolanaKeypairFromMnemonic(
  phrase: string,
  accountIndex = 0,
  passphrase = "",
): Promise<{ keypair: Keypair; path: string; normalizedPhrase: string }> {
  const normalizedPhrase = normalizeSeedPhrase(phrase);
  if (!isValidSeedPhrase(normalizedPhrase)) {
    throw new Error("Invalid BIP-39 seed phrase (check words and checksum)");
  }
  const seed = await mnemonicToSeed(normalizedPhrase, passphrase);
  const keypair = await deriveEd25519FromSeed(seed, accountIndex);
  return { keypair, path: solanaDerivationPath(accountIndex), normalizedPhrase };
}

export async function derivePreviewAccountsFromMnemonic(
  phrase: string,
  count = 3,
  passphrase = "",
): Promise<Array<{ index: number; path: string; pubkey: string }>> {
  const normalizedPhrase = normalizeSeedPhrase(phrase);
  if (!isValidSeedPhrase(normalizedPhrase)) return [];
  const seed = await mnemonicToSeed(normalizedPhrase, passphrase);
  const out: Array<{ index: number; path: string; pubkey: string }> = [];
  for (let i = 0; i < count; i++) {
    const kp = await deriveEd25519FromSeed(seed, i);
    out.push({ index: i, path: solanaDerivationPath(i), pubkey: kp.publicKey.toBase58() });
  }
  return out;
}
