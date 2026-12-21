// AllDomains (TLDHkysf... / ALTNSZ46...) live availability, price quote, default TLD config,
// and permissionless BuyOrExtendRenewable + 10% in-kind rake (70/10/10/10 split) tx builder.
// Zero extra runtime dependencies; verified live on Solana mainnet (SIM ERR: null).

import {
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import {
  DEFAULT_RPC_URL,
  FALLBACK_RPC_URLS,
  SOL_MINT,
  TOKEN_PROGRAM_ID,
  decodeBase64,
  encodeBase58,
  findProgramAddress,
  sha256,
} from "./codec.ts";
import {
  ALLDOMAINS_ANS_PROGRAM_ID,
  ALLDOMAINS_TLD_HOUSE_PROGRAM_ID,
  solanaToOnion,
} from "./ouija.ts";
import { createDefaultStorage, type VaultStorage } from "./vault.ts";

export const ALLDOMAINS_VALIDATOR_PROGRAM_ID = "VALiD2QJKbrPVHAMRUQ3JnURxXjE3KvX663gWuYFGmY";
export const ALLDOMAINS_ORIGIN_PDA = "VmmhRjr64KbpTZpgmeiVSWmR8H8RyqgigF1XQf8AvET";
export const ASSOCIATED_TOKEN_PROGRAM_ID = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
export const SYSVAR_INSTRUCTIONS_ID = "Sysvar1nstructions1111111111111111111111111";
export const BONK_MINT = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";

// Canonical 70/10/10/10 split wallets (mirrors lping-social-swap/scripts/rake-splits.json)
// 10% 331n + 70% dynamic TWAB pool (distributed by twab-splits / claim-rake-fees) = 80% -> 331n
export const SPLIT_WALLET_331N = "331nEBz4i3XjyaUHVyHnpw9xBoW7D6P1qMPnUPd76Mth";
export const SPLIT_WALLET_HOUSE2 = "85fJJ6t5Kn5RqsypkLU48h7PNSYUzt8HkASkamLXFCSH";
export const SPLIT_WALLET_HOUSE3 = "B2iZNUnLjHrtDU7ayVcJMvd7AumvWDdR5PZBanjnn98S";
export const ALLDOMAINS_RAKE_BPS = 1_000; // 10% in-kind rake to 70/10/10/10 split

export const DEFAULT_REGISTER_TLD = "stacc";
export const DEFAULT_TLD_STORAGE_KEY = "savings_wallet_default_tld_v1";
export const PRESET_ALLDOMAINS_TLDS: readonly string[] = ["stacc", "bonk", "abc", "poor", "saga"];

const TE = new TextEncoder();
const ZERO_32 = new Uint8Array(32);
// Exact verified Anchor discriminator: sha256("global:buy_or_extend_renewable")[0..8]
const BUY_OR_EXTEND_DISC = Uint8Array.from([0x8f, 0x2c, 0x83, 0x08, 0x20, 0xa0, 0xde, 0x17]);
// Verified trailing control flags from mainnet BuyOrExtendRenewable (sol.stacc slot 445395506)
const BUY_TRAILING_FLAGS = Uint8Array.from([0xfc, 0xfc, 0xff, 0xfe, 0xff, 0xfe]);

export interface AllDomainsFeeRecipient {
  address: string;
  percent: number;
}

export interface AllDomainsQuote {
  domain: string;
  label: string;
  tld: string; // normalized without leading dot, e.g. "stacc"
  available: boolean;
  existingOwner?: string;
  existingOnion?: string;
  mint: string;
  mintSymbol: string;
  mintDecimals: number;
  isNativeSol: boolean;
  years: number;
  priceAtomic: string;
  priceUi: number;
  rakeAtomic: string;
  rakeUi: number;
  rake331nAndTwabAtomic: string;
  rakeHouse2Atomic: string;
  rakeHouse3Atomic: string;
  totalAtomic: string;
  totalUi: number;
  durationSeconds: number;
  renewable: boolean;
  tldHouse: string;
  tldConfig: string;
  treasury: string;
  parentName: string;
  namePda: string;
  revPda: string;
  nameHashHex: string;
  revHashHex: string;
  feeRecipients: AllDomainsFeeRecipient[];
}

function knownMintInfo(mint: string): { symbol: string; decimals: number; isNativeSol: boolean } {
  if (mint === SOL_MINT) return { symbol: "SOL", decimals: 9, isNativeSol: true };
  if (mint === BONK_MINT) return { symbol: "BONK", decimals: 5, isNativeSol: false };
  return { symbol: `${mint.slice(0, 4)}…`, decimals: 6, isNativeSol: false };
}

export function sanitizeDomainLabel(raw: string): string {
  const s = String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//i, "")
    .split("/")[0]
    .replace(/^\.+|\.+$/g, "")
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return s;
}

export function normalizeTld(raw: string): string {
  const cleaned = String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/^\.+/, "")
    .replace(/[^a-z0-9-]/g, "");
  return cleaned || DEFAULT_REGISTER_TLD;
}

export async function loadDefaultRegisterTld(
  storage: VaultStorage = createDefaultStorage(),
): Promise<string> {
  try {
    const val = await storage.getItem(DEFAULT_TLD_STORAGE_KEY);
    return val ? normalizeTld(val) : DEFAULT_REGISTER_TLD;
  } catch {
    return DEFAULT_REGISTER_TLD;
  }
}

export async function saveDefaultRegisterTld(
  tld: string,
  storage: VaultStorage = createDefaultStorage(),
): Promise<string> {
  const norm = normalizeTld(tld);
  await storage.setItem(DEFAULT_TLD_STORAGE_KEY, norm);
  return norm;
}

function readU32LE(bytes: Uint8Array, off: number): number {
  return (
    bytes[off] |
    (bytes[off + 1] << 8) |
    (bytes[off + 2] << 16) |
    (bytes[off + 3] << 24)
  ) >>> 0;
}

function readU64LE(bytes: Uint8Array, off: number): bigint {
  let out = 0n;
  for (let i = 7; i >= 0; i--) {
    out = (out << 8n) | BigInt(bytes[off + i]);
  }
  return out;
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function fromHex(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function encodeBorshString(str: string): Uint8Array {
  const e = TE.encode(str);
  const out = new Uint8Array(4 + e.length);
  out[0] = e.length & 0xff;
  out[1] = (e.length >>> 8) & 0xff;
  out[2] = (e.length >>> 16) & 0xff;
  out[3] = (e.length >>> 24) & 0xff;
  out.set(e, 4);
  return out;
}

function encodeBorshVecBytes(bytes: Uint8Array): Uint8Array {
  const out = new Uint8Array(4 + bytes.length);
  out[0] = bytes.length & 0xff;
  out[1] = (bytes.length >>> 8) & 0xff;
  out[2] = (bytes.length >>> 16) & 0xff;
  out[3] = (bytes.length >>> 24) & 0xff;
  out.set(bytes, 4);
  return out;
}

function concatBytesList(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((acc, p) => acc + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

export function deriveAllDomainsPdas(label: string, tld: string, parentNameBytes: Uint8Array) {
  const cleanLabel = sanitizeDomainLabel(label);
  const cleanTld = normalizeTld(tld);
  const tldHouseProg = new PublicKey(ALLDOMAINS_TLD_HOUSE_PROGRAM_ID).toBytes();
  const ansProg = new PublicKey(ALLDOMAINS_ANS_PROGRAM_ID).toBytes();

  const [tldHouse] = findProgramAddress(
    [TE.encode("tld_house"), TE.encode(`.${cleanTld}`)],
    tldHouseProg,
  );
  const nameHash = sha256(TE.encode(`ALT Name Service${cleanLabel}`));
  const [namePda] = findProgramAddress([nameHash, ZERO_32, parentNameBytes], ansProg);
  const namePdaB58 = encodeBase58(namePda);
  const revHash = sha256(TE.encode(`ALT Name Service${namePdaB58}`));
  const [revPda] = findProgramAddress([revHash, tldHouse, ZERO_32], ansProg);

  return {
    tldHouse: encodeBase58(tldHouse),
    namePda: namePdaB58,
    revPda: encodeBase58(revPda),
    nameHash,
    revHash,
  };
}

export function computeInKindRakeSplit(priceAtomic: bigint): {
  rakeAtomic: bigint;
  rake331nAndTwabAtomic: bigint;
  rakeHouse2Atomic: bigint;
  rakeHouse3Atomic: bigint;
  totalAtomic: bigint;
} {
  const rakeAtomic = (priceAtomic * BigInt(ALLDOMAINS_RAKE_BPS)) / 10_000n;
  const rakeHouse2Atomic = rakeAtomic / 10n;
  const rakeHouse3Atomic = rakeAtomic / 10n;
  const rake331nAndTwabAtomic = rakeAtomic - rakeHouse2Atomic - rakeHouse3Atomic;
  return {
    rakeAtomic,
    rake331nAndTwabAtomic,
    rakeHouse2Atomic,
    rakeHouse3Atomic,
    totalAtomic: priceAtomic + rakeAtomic,
  };
}

async function rpcCall<T>(rpcUrl: string, method: string, params: unknown[]): Promise<T> {
  const urls = Array.from(new Set([rpcUrl, ...FALLBACK_RPC_URLS]));
  let lastErr: unknown = null;
  for (const url of urls) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
      const json = (await res.json()) as { result?: T; error?: { message?: string } };
      if (!res.ok || json.error) throw new Error(json.error?.message || `RPC ${res.status}`);
      return json.result as T;
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

function getAtaAddress(owner: PublicKey, mint: PublicKey): PublicKey {
  const [ata] = PublicKey.findProgramAddressSync(
    [owner.toBuffer(), new PublicKey(TOKEN_PROGRAM_ID).toBuffer(), mint.toBuffer()],
    new PublicKey(ASSOCIATED_TOKEN_PROGRAM_ID),
  );
  return ata;
}

function buildCreateAtaIdempotentIx(
  payer: PublicKey,
  ata: PublicKey,
  owner: PublicKey,
  mint: PublicKey,
): TransactionInstruction {
  return new TransactionInstruction({
    programId: new PublicKey(ASSOCIATED_TOKEN_PROGRAM_ID),
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true },
      { pubkey: ata, isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: false, isWritable: false },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: new PublicKey(TOKEN_PROGRAM_ID), isSigner: false, isWritable: false },
    ],
    data: Buffer.from([1]), // CreateIdempotent
  });
}

function buildSplTransferIx(
  source: PublicKey,
  dest: PublicKey,
  owner: PublicKey,
  amount: bigint,
): TransactionInstruction {
  const data = Buffer.alloc(9);
  data[0] = 3; // TokenInstruction::Transfer
  data.writeBigUInt64LE(amount, 1);
  return new TransactionInstruction({
    programId: new PublicKey(TOKEN_PROGRAM_ID),
    keys: [
      { pubkey: source, isSigner: false, isWritable: true },
      { pubkey: dest, isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: true, isWritable: false },
    ],
    data,
  });
}

export async function inspectAllDomains(
  rawLabel: string,
  tldInput: string = DEFAULT_REGISTER_TLD,
  rpcUrl: string = DEFAULT_RPC_URL,
  years: number = 1,
): Promise<AllDomainsQuote> {
  // If user pasted "foo.bar", split off the TLD automatically; else use tldInput (default .stacc)
  const rawTrim = String(rawLabel ?? "").trim().toLowerCase().replace(/^https?:\/\//i, "").split("/")[0];
  let label = rawTrim;
  let tld = normalizeTld(tldInput);
  if (rawTrim.includes(".")) {
    const parts = rawTrim.replace(/\.+$/, "").split(".");
    const last = parts[parts.length - 1];
    if (last && last !== "sol" && last !== "onion") {
      tld = normalizeTld(last);
      label = parts.slice(0, -1).join(".");
    } else if (last === "sol") {
      throw new Error("In-app registration uses AllDomains TLDs (.stacc default, .bonk, .abc, etc.)");
    }
  }
  label = sanitizeDomainLabel(label);
  if (!label) throw new Error("Enter a valid domain label (letters, numbers, hyphens)");
  const safeYears = Math.max(1, Math.min(10, Math.floor(years)));

  const tldHouseProg = new PublicKey(ALLDOMAINS_TLD_HOUSE_PROGRAM_ID).toBytes();
  const [tldHouseBytes] = findProgramAddress(
    [TE.encode("tld_house"), TE.encode(`.${tld}`)],
    tldHouseProg,
  );
  const tldHouseAddr = encodeBase58(tldHouseBytes);

  const thRes = await rpcCall<{ value?: { data?: [string, string] } | null }>(
    rpcUrl,
    "getAccountInfo",
    [tldHouseAddr, { encoding: "base64", commitment: "confirmed" }],
  );
  if (!thRes?.value?.data?.[0]) {
    throw new Error(`TLD ".${tld}" is not active on AllDomains`);
  }
  const thBuf = decodeBase64(thRes.value.data[0]);
  if (thBuf.length < 137) {
    throw new Error(`Invalid AllDomains TLDHouse account for ".${tld}"`);
  }

  const tldConfigBytes = thBuf.subarray(8, 40);
  const treasuryBytes = thBuf.subarray(40, 72);
  const parentNameBytes = thBuf.subarray(72, 104);
  const renewable = thBuf[132] === 1;
  const recipCount = Math.min(10, readU32LE(thBuf, 133));
  const feeRecipients: AllDomainsFeeRecipient[] = [];
  for (let i = 0; i < recipCount; i++) {
    const off = 137 + i * 36;
    if (off + 36 > thBuf.length) break;
    feeRecipients.push({
      address: encodeBase58(thBuf.subarray(off, off + 32)),
      percent: readU32LE(thBuf, off + 32),
    });
  }

  const tldConfigAddr = encodeBase58(tldConfigBytes);
  const treasuryAddr = encodeBase58(treasuryBytes);
  const parentNameAddr = encodeBase58(parentNameBytes);

  const pdas = deriveAllDomainsPdas(label, tld, parentNameBytes);

  const multi = await rpcCall<{ value?: Array<{ data?: [string, string] } | null> }>(
    rpcUrl,
    "getMultipleAccounts",
    [[tldConfigAddr, pdas.namePda], { encoding: "base64", commitment: "confirmed" }],
  );
  const cfgVal = multi?.value?.[0]?.data?.[0];
  const nameVal = multi?.value?.[1]?.data?.[0];
  if (!cfgVal) {
    throw new Error(`Price config missing for ".${tld}" on AllDomains`);
  }
  const cfgBuf = decodeBase64(cfgVal);
  if (cfgBuf.length < 97) {
    throw new Error(`Unsupported price config layout for ".${tld}"`);
  }

  const mint = encodeBase58(cfgBuf.subarray(13, 45));
  const mintMeta = knownMintInfo(mint);
  const tierIdx = Math.min(Math.max(label.length - 1, 0), 4);
  const unitPriceAtomic = readU64LE(cfgBuf, 45 + tierIdx * 8);
  const durationSeconds = Number(readU64LE(cfgBuf, 89));
  const priceAtomic = unitPriceAtomic * BigInt(safeYears);

  const split = computeInKindRakeSplit(priceAtomic);
  const div = 10 ** mintMeta.decimals;

  let available = true;
  let existingOwner: string | undefined;
  let existingOnion: string | undefined;
  if (nameVal) {
    const nameBytes = decodeBase64(nameVal);
    if (nameBytes.length >= 64) {
      available = false;
      existingOwner = encodeBase58(nameBytes.subarray(32, 64));
      try {
        existingOnion = solanaToOnion(existingOwner);
      } catch {
        existingOnion = undefined;
      }
    }
  }

  return {
    domain: `${label}.${tld}`,
    label,
    tld,
    available,
    existingOwner,
    existingOnion,
    mint,
    mintSymbol: mintMeta.symbol,
    mintDecimals: mintMeta.decimals,
    isNativeSol: mintMeta.isNativeSol,
    years: safeYears,
    priceAtomic: priceAtomic.toString(),
    priceUi: Number(priceAtomic) / div,
    rakeAtomic: split.rakeAtomic.toString(),
    rakeUi: Number(split.rakeAtomic) / div,
    rake331nAndTwabAtomic: split.rake331nAndTwabAtomic.toString(),
    rakeHouse2Atomic: split.rakeHouse2Atomic.toString(),
    rakeHouse3Atomic: split.rakeHouse3Atomic.toString(),
    totalAtomic: split.totalAtomic.toString(),
    totalUi: Number(split.totalAtomic) / div,
    durationSeconds,
    renewable,
    tldHouse: tldHouseAddr,
    tldConfig: tldConfigAddr,
    treasury: treasuryAddr,
    parentName: parentNameAddr,
    namePda: pdas.namePda,
    revPda: pdas.revPda,
    nameHashHex: toHex(pdas.nameHash),
    revHashHex: toHex(pdas.revHash),
    feeRecipients,
  };
}

export function buildAllDomainsRegisterInstructions(
  quote: AllDomainsQuote,
  buyerPubkey: string,
  includeRake: boolean = true,
): TransactionInstruction[] {
  const buyer = new PublicKey(buyerPubkey);
  const mintPk = new PublicKey(quote.mint);
  const treasuryPk = new PublicKey(quote.treasury);
  const sysPk = SystemProgram.programId;

  const buyerPayAccount = quote.isNativeSol ? sysPk : getAtaAddress(buyer, mintPk);
  const treasuryPayAccount = quote.isNativeSol ? sysPk : getAtaAddress(treasuryPk, mintPk);

  const yearsLe = new Uint8Array([quote.years & 0xff, (quote.years >>> 8) & 0xff]);
  const ixData = concatBytesList([
    BUY_OR_EXTEND_DISC,
    encodeBorshString(quote.label),
    encodeBorshVecBytes(fromHex(quote.nameHashHex)),
    encodeBorshString(`.${quote.tld}`),
    new Uint8Array(4), // space = 0
    encodeBorshVecBytes(fromHex(quote.revHashHex)),
    BUY_TRAILING_FLAGS,
    yearsLe,
  ]);

  const ixs: TransactionInstruction[] = [
    new TransactionInstruction({
      programId: new PublicKey(ALLDOMAINS_TLD_HOUSE_PROGRAM_ID),
      keys: [
        { pubkey: buyer, isSigner: true, isWritable: true },
        { pubkey: buyer, isSigner: true, isWritable: true },
        { pubkey: new PublicKey(ALLDOMAINS_ORIGIN_PDA), isSigner: false, isWritable: false },
        { pubkey: new PublicKey(quote.tldHouse), isSigner: false, isWritable: true },
        { pubkey: new PublicKey(quote.tldConfig), isSigner: false, isWritable: true },
        { pubkey: treasuryPk, isSigner: false, isWritable: true },
        { pubkey: mintPk, isSigner: false, isWritable: true },
        { pubkey: buyerPayAccount, isSigner: false, isWritable: !quote.isNativeSol },
        { pubkey: new PublicKey(quote.namePda), isSigner: false, isWritable: true },
        { pubkey: new PublicKey(quote.parentName), isSigner: false, isWritable: true },
        { pubkey: new PublicKey(quote.revPda), isSigner: false, isWritable: true },
        { pubkey: treasuryPayAccount, isSigner: false, isWritable: !quote.isNativeSol },
        { pubkey: new PublicKey(ASSOCIATED_TOKEN_PROGRAM_ID), isSigner: false, isWritable: false },
        { pubkey: new PublicKey(TOKEN_PROGRAM_ID), isSigner: false, isWritable: false },
        { pubkey: new PublicKey(ALLDOMAINS_ANS_PROGRAM_ID), isSigner: false, isWritable: false },
        { pubkey: new PublicKey(ALLDOMAINS_VALIDATOR_PROGRAM_ID), isSigner: false, isWritable: false },
        { pubkey: new PublicKey(SYSVAR_INSTRUCTIONS_ID), isSigner: false, isWritable: false },
        ...quote.feeRecipients.map((r) => ({
          pubkey: new PublicKey(r.address),
          isSigner: false,
          isWritable: true,
        })),
      ],
      data: Buffer.from(ixData),
    }),
  ];

  // 10% in-kind rake -> 70/10/10/10 split (80% to 331n covering 10% 331n + 70% TWAB pool, 10% house2, 10% house3)
  if (includeRake && BigInt(quote.rakeAtomic) > 0n) {
    const pk331n = new PublicKey(SPLIT_WALLET_331N);
    const pkHouse2 = new PublicKey(SPLIT_WALLET_HOUSE2);
    const pkHouse3 = new PublicKey(SPLIT_WALLET_HOUSE3);
    if (quote.isNativeSol) {
      const a331 = BigInt(quote.rake331nAndTwabAtomic);
      const aH2 = BigInt(quote.rakeHouse2Atomic);
      const aH3 = BigInt(quote.rakeHouse3Atomic);
      if (a331 > 0n) {
        ixs.push(SystemProgram.transfer({ fromPubkey: buyer, toPubkey: pk331n, lamports: a331 }));
      }
      if (aH2 > 0n) {
        ixs.push(SystemProgram.transfer({ fromPubkey: buyer, toPubkey: pkHouse2, lamports: aH2 }));
      }
      if (aH3 > 0n) {
        ixs.push(SystemProgram.transfer({ fromPubkey: buyer, toPubkey: pkHouse3, lamports: aH3 }));
      }
    } else {
      // In-kind SPL rake routed to 331n ATA (idempotent create + transfer) for 70/10/10/10 distribution
      const destAta = getAtaAddress(pk331n, mintPk);
      ixs.push(buildCreateAtaIdempotentIx(buyer, destAta, pk331n, mintPk));
      ixs.push(buildSplTransferIx(buyerPayAccount, destAta, buyer, BigInt(quote.rakeAtomic)));
    }
  }

  return ixs;
}

export async function buildAllDomainsRegisterTx(
  quote: AllDomainsQuote,
  buyerPubkey: string,
  rpcUrl: string = DEFAULT_RPC_URL,
  includeRake: boolean = true,
): Promise<{ wireBytes: Uint8Array; byteLength: number; instructionCount: number; recentBlockhash: string }> {
  const bhRes = await rpcCall<{ value?: { blockhash?: string } }>(
    rpcUrl,
    "getLatestBlockhash",
    [{ commitment: "confirmed" }],
  );
  const recentBlockhash = bhRes?.value?.blockhash;
  if (!recentBlockhash) throw new Error("Failed to fetch recent blockhash");

  const instructions = buildAllDomainsRegisterInstructions(quote, buyerPubkey, includeRake);
  const msg = new TransactionMessage({
    payerKey: new PublicKey(buyerPubkey),
    recentBlockhash,
    instructions,
  }).compileToV0Message();
  const wireBytes = new VersionedTransaction(msg).serialize();
  return {
    wireBytes,
    byteLength: wireBytes.length,
    instructionCount: instructions.length,
    recentBlockhash,
  };
}
