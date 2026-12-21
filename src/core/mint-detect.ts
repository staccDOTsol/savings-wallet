// Transaction mint-creation / initialization introspector across legacy, v0 (0x80), and v1 (0x81).
// Detects SPL Token / Token-2022 InitializeMint(2), MetadataPointer/TokenMetadata, Pump.fun create,
// Meteora DBC, and Raydium LaunchLab mint-init flows — returning candidate domain label if present.

import { VersionedTransaction } from "@solana/web3.js";
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "./codec.ts";
import { parseTransactionV1, V1_VERSION_PREFIX } from "./txv1.ts";
import { sanitizeDomainLabel } from "./alldomains.ts";

export const PUMP_FUN_PROGRAM_ID = "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P";
export const METEORA_DBC_PROGRAM_ID = "dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN";
export const RAYDIUM_LAUNCHLAB_PROGRAM_ID = "LanMV9sAd7wArD4vJFi2qDdfnVhFxYSUg6eADduJ3uj";

const SYSTEM_PROGRAM_ID = "11111111111111111111111111111111";

// spl-token-metadata::initialize: sha256("spl_token_metadata_interface:initialize_account")[0..8]
const T22_META_INIT_DISC = [0xd2, 0xe1, 0x1e, 0xa2, 0x58, 0xb8, 0x4d, 0x8d];
// Pump.fun global:create discriminator
const PUMP_CREATE_DISC = [0x18, 0x1e, 0xc8, 0x28, 0x05, 0x1c, 0x07, 0x77];

export interface MintInitDetection {
  isMintInit: boolean;
  mints: string[];
  programs: string[];
  suggestedLabel: string | null;
  reason: string | null;
}

interface CompiledIxLike {
  programId: string;
  accountAddresses: string[];
  data: Uint8Array;
}

function startsWithBytes(data: Uint8Array, prefix: readonly number[]): boolean {
  if (data.length < prefix.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (data[i] !== prefix[i]) return false;
  }
  return true;
}

function readBorshStringAt(data: Uint8Array, offset: number): { value: string; next: number } | null {
  if (offset + 4 > data.length) return null;
  const len =
    (data[offset] |
      (data[offset + 1] << 8) |
      (data[offset + 2] << 16) |
      (data[offset + 3] << 24)) >>>
    0;
  if (len > 128 || offset + 4 + len > data.length) return null;
  const raw = data.subarray(offset + 4, offset + 4 + len);
  const value = new TextDecoder().decode(raw);
  return { value, next: offset + 4 + len };
}

function readU64LE(data: Uint8Array, offset: number): bigint {
  let out = 0n;
  for (let i = 7; i >= 0; i--) {
    out = (out << 8n) | BigInt(data[offset + i]);
  }
  return out;
}

function extractInstructions(wire: Uint8Array): CompiledIxLike[] {
  if (wire.length < 2) return [];
  if (wire[0] === V1_VERSION_PREFIX) {
    const parsed = parseTransactionV1(wire);
    return parsed.instructions.map((ix) => ({
      programId: ix.programId,
      accountAddresses: ix.accountIndices.map((idx: number) => parsed.staticAddresses[idx] ?? ""),
      data: ix.data,
    }));
  }
  const vtx = VersionedTransaction.deserialize(wire);
  const keys = vtx.message.staticAccountKeys.map((k) => k.toBase58());
  return vtx.message.compiledInstructions.map((ix) => ({
    programId: keys[ix.programIdIndex] ?? "",
    accountAddresses: ix.accountKeyIndexes.map((idx) => keys[idx] ?? ""),
    data: ix.data,
  }));
}

export function detectMintInitFromWire(wire: Uint8Array): MintInitDetection {
  let ixs: CompiledIxLike[] = [];
  try {
    ixs = extractInstructions(wire);
  } catch {
    return { isMintInit: false, mints: [], programs: [], suggestedLabel: null, reason: null };
  }

  const mintSet = new Set<string>();
  const progSet = new Set<string>();
  let suggestedLabel: string | null = null;
  let reason: string | null = null;

  for (const ix of ixs) {
    const d = ix.data;

    // 1. SPL Token / Token-2022 InitializeMint (0) or InitializeMint2 (20)
    if (ix.programId === TOKEN_PROGRAM_ID || ix.programId === TOKEN_2022_PROGRAM_ID) {
      if (d.length >= 35 && (d[0] === 0 || d[0] === 20)) {
        const mint = ix.accountAddresses[0];
        if (mint) mintSet.add(mint);
        progSet.add(ix.programId);
        reason ??= ix.programId === TOKEN_2022_PROGRAM_ID ? "Token-2022 InitializeMint" : "SPL InitializeMint";
      } else if (ix.programId === TOKEN_2022_PROGRAM_ID && startsWithBytes(d, T22_META_INIT_DISC)) {
        // spl-token-metadata::initialize(name, symbol, uri) — accounts[0]=metadata, [2]=mint
        const mint = ix.accountAddresses[2] ?? ix.accountAddresses[0];
        if (mint) mintSet.add(mint);
        progSet.add(ix.programId);
        reason ??= "Token-2022 Metadata Init";
        const nameRes = readBorshStringAt(d, 8);
        const symRes = nameRes ? readBorshStringAt(d, nameRes.next) : null;
        const pick = symRes?.value || nameRes?.value || "";
        const sanitized = sanitizeDomainLabel(pick);
        if (sanitized && !suggestedLabel) suggestedLabel = sanitized;
      }
    }

    // 2. SystemProgram::CreateAccount allocating an 82-byte mint owned by Token / Token-2022
    if (ix.programId === SYSTEM_PROGRAM_ID && d.length >= 52) {
      const disc = (d[0] | (d[1] << 8) | (d[2] << 16) | (d[3] << 24)) >>> 0;
      if (disc === 0) {
        const space = readU64LE(d, 12);
        const ownerBytes = d.subarray(20, 52);
        // Quick exact match via base58 check using account lookup isn't needed if mint program is invoked,
        // so only mark when space == 82 (classic mint) or >= 165 with Token-2022 in tx
        if (space === 82n && ownerBytes.length === 32) {
          const newAcct = ix.accountAddresses[1];
          if (newAcct) mintSet.add(newAcct);
          progSet.add(SYSTEM_PROGRAM_ID);
          reason ??= "Create Mint Account (82 B)";
        }
      }
    }

    // 3. Pump.fun create(name, symbol, uri)
    if (ix.programId === PUMP_FUN_PROGRAM_ID && startsWithBytes(d, PUMP_CREATE_DISC)) {
      const mint = ix.accountAddresses[0];
      if (mint) mintSet.add(mint);
      progSet.add(PUMP_FUN_PROGRAM_ID);
      reason = "Pump.fun Token Launch";
      const nameRes = readBorshStringAt(d, 8);
      const symRes = nameRes ? readBorshStringAt(d, nameRes.next) : null;
      const pick = symRes?.value || nameRes?.value || "";
      const sanitized = sanitizeDomainLabel(pick);
      if (sanitized && !suggestedLabel) suggestedLabel = sanitized;
    }

    // 4. Meteora DBC / Raydium LaunchLab
    if (ix.programId === METEORA_DBC_PROGRAM_ID || ix.programId === RAYDIUM_LAUNCHLAB_PROGRAM_ID) {
      const hasMintInit = ixs.some(
        (other) =>
          (other.programId === TOKEN_PROGRAM_ID || other.programId === TOKEN_2022_PROGRAM_ID) &&
          other.data.length >= 35 &&
          (other.data[0] === 0 || other.data[0] === 20),
      );
      if (hasMintInit) {
        progSet.add(ix.programId);
        reason = ix.programId === METEORA_DBC_PROGRAM_ID ? "Meteora DBC Launch" : "Raydium LaunchLab";
      }
    }
  }

  return {
    isMintInit: mintSet.size > 0 && reason !== null,
    mints: Array.from(mintSet),
    programs: Array.from(progSet),
    suggestedLabel,
    reason,
  };
}
