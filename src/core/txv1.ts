// Bit-exact Solana Transaction v1 (SIMD-0385, prefix 0x81, <= 4,096 B, zero ALT) compiler + parser.
// Matches verified mainnet wire layout from lping-social-swap/src/core/txv1.ts:
//   [0]        u8      0x81
//   [1]        u8      numRequiredSignatures
//   [2]        u8      numReadonlySignedAccounts
//   [3]        u8      numReadonlyUnsignedAccounts
//   [4..8]     u32le   configMask
//   [8..40]    [u8;32] recentBlockhash
//   [40]       u8      numInstructions
//   [41]       u8      numAddresses
//   [42..+32N] [32B]*N staticAddresses (writableSigners[payer first], readonlySigners, writableNonSigners, readonlyNonSigners)
//   [..+4P]    configValues (ascending mask bits: priorityFee u64le [0x03], cuLimit u32le [0x04], loadedData u32le [0x08], heap u32le [0x10])
//   [..+4M]    instruction headers: [programIdIndex:u8, numAccounts:u8, dataLen:u16le] * M
//   [..+sum]   instruction payloads: [accountIndices:u8[numAccounts], data:u8[dataLen]] * M
//   [end-64S..end] signatures (64B * numRequiredSignatures)

import { concatBytes, decodeBase58, encodeBase58, encodeBase64 } from "./codec.ts";

export const V1_VERSION_PREFIX = 0x81;
export const V1_MAX_TX_BYTES = 4_096;
export const V1_MAX_ACCOUNTS = 64;
export const V1_CFG_PRIORITY_FEE = 0x03; // u64le total priority fee in lamports (bits 0 and 1)
export const V1_CFG_CU_LIMIT = 0x04; // u32le CU limit (bit 2)
export const V1_CFG_LOADED_ACCOUNTS_DATA_SIZE = 0x08; // u32le (bit 3)
export const V1_CFG_HEAP_SIZE = 0x10; // u32le (bit 4)

export interface RawAccountMeta {
  address: string;
  isSigner: boolean;
  isWritable: boolean;
}

export interface RawInstruction {
  programId: string;
  keys: RawAccountMeta[];
  data: Uint8Array;
}

export interface V1Config {
  priorityFeeLamports?: bigint;
  computeUnitLimit?: number;
  loadedAccountsDataSizeLimit?: number;
  heapSize?: number;
}

export interface CompiledV1Unsigned {
  version: 1;
  feePayer: string;
  signerPubkeys: string[];
  staticAddresses: string[];
  numRequiredSignatures: number;
  numReadonlySignedAccounts: number;
  numReadonlyUnsignedAccounts: number;
  configMask: number;
  messageBytes: Uint8Array;
  wireBytes: Uint8Array;
  wireBase64: string;
  txBytesLength: number;
  accountCount: number;
  exceedsV1Limit: boolean;
  exceedsAccountLimit: boolean;
}

export interface ParsedV1Instruction {
  programIdIndex: number;
  programId: string;
  accountIndices: number[];
  data: Uint8Array;
}

export interface ParsedV1Transaction {
  version: 1;
  numRequiredSignatures: number;
  numReadonlySignedAccounts: number;
  numReadonlyUnsignedAccounts: number;
  configMask: number;
  config: V1Config;
  recentBlockhash: string;
  numInstructions: number;
  numAddresses: number;
  staticAddresses: string[];
  signerPubkeys: string[];
  feePayer: string;
  instructions: ParsedV1Instruction[];
  programIds: string[];
  messageBytes: Uint8Array;
  messageEnd: number;
  signatures: Uint8Array[];
  wireBytes: Uint8Array;
  txBytesLength: number;
}

function u16le(v: number): Uint8Array {
  return Uint8Array.of(v & 0xff, (v >>> 8) & 0xff);
}
function u32le(v: number): Uint8Array {
  return Uint8Array.of(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);
}
function u64le(v: bigint): Uint8Array {
  const out = new Uint8Array(8);
  let x = v;
  for (let i = 0; i < 8; i++) {
    out[i] = Number(x & 0xffn);
    x >>= 8n;
  }
  return out;
}

function readU16le(b: Uint8Array, offset: number): number {
  return b[offset] | (b[offset + 1] << 8);
}
function readU32le(b: Uint8Array, offset: number): number {
  return (b[offset] | (b[offset + 1] << 8) | (b[offset + 2] << 16) | (b[offset + 3] << 24)) >>> 0;
}
function readU64le(b: Uint8Array, offset: number): bigint {
  let out = 0n;
  for (let i = 7; i >= 0; i--) {
    out = (out << 8n) | BigInt(b[offset + i]);
  }
  return out;
}

export function compileUnsignedTransactionV1(
  feePayer: string,
  recentBlockhash: string,
  instructions: RawInstruction[],
  config: V1Config = {},
): CompiledV1Unsigned {
  if (instructions.length === 0 || instructions.length > 255) {
    throw new Error(`invalid instruction count: ${instructions.length}`);
  }
  const map = new Map<string, { address: string; isSigner: boolean; isWritable: boolean; isProgram: boolean }>();
  const touch = (address: string, isSigner: boolean, isWritable: boolean, isProgram: boolean) => {
    const prev = map.get(address);
    if (prev) {
      prev.isSigner ||= isSigner;
      prev.isWritable ||= isWritable;
      prev.isProgram ||= isProgram;
    } else {
      map.set(address, { address, isSigner, isWritable, isProgram });
    }
  };
  touch(feePayer, true, true, false);
  for (const ix of instructions) {
    touch(ix.programId, false, false, true);
    for (const k of ix.keys) {
      touch(k.address, k.isSigner, k.isWritable, false);
    }
  }

  const ws: string[] = [feePayer];
  const rs: string[] = [];
  const wn: string[] = [];
  const rn: string[] = [];

  for (const e of map.values()) {
    if (e.address === feePayer) continue;
    if (e.isSigner && e.isWritable) ws.push(e.address);
    else if (e.isSigner) rs.push(e.address);
    else if (e.isWritable) wn.push(e.address);
    else rn.push(e.address);
  }

  const staticAddresses = [...ws, ...rs, ...wn, ...rn];
  const idxMap = new Map<string, number>();
  staticAddresses.forEach((a, i) => idxMap.set(a, i));

  let configMask = 0;
  const configParts: Uint8Array[] = [];
  if (config.priorityFeeLamports !== undefined) {
    configMask |= V1_CFG_PRIORITY_FEE;
    configParts.push(u64le(config.priorityFeeLamports));
  }
  if (config.computeUnitLimit !== undefined) {
    configMask |= V1_CFG_CU_LIMIT;
    configParts.push(u32le(config.computeUnitLimit));
  }
  if (config.loadedAccountsDataSizeLimit !== undefined) {
    configMask |= V1_CFG_LOADED_ACCOUNTS_DATA_SIZE;
    configParts.push(u32le(config.loadedAccountsDataSizeLimit));
  }
  if (config.heapSize !== undefined) {
    configMask |= V1_CFG_HEAP_SIZE;
    configParts.push(u32le(config.heapSize));
  }

  const headerParts: Uint8Array[] = [];
  const payloadParts: Uint8Array[] = [];
  for (const ix of instructions) {
    const pidIdx = idxMap.get(ix.programId);
    if (pidIdx === undefined) throw new Error("missing program index");
    headerParts.push(Uint8Array.of(pidIdx, ix.keys.length), u16le(ix.data.length));
    const acctBytes = new Uint8Array(ix.keys.length);
    for (let i = 0; i < ix.keys.length; i++) {
      const ki = idxMap.get(ix.keys[i].address);
      if (ki === undefined) throw new Error("missing key index");
      acctBytes[i] = ki;
    }
    payloadParts.push(acctBytes, ix.data);
  }

  const messageBytes = concatBytes([
    Uint8Array.of(V1_VERSION_PREFIX, ws.length + rs.length, rs.length, rn.length),
    u32le(configMask),
    decodeBase58(recentBlockhash, 32),
    Uint8Array.of(instructions.length, staticAddresses.length),
    ...staticAddresses.map((a) => decodeBase58(a, 32)),
    ...configParts,
    ...headerParts,
    ...payloadParts,
  ]);

  const sigBytes = new Uint8Array((ws.length + rs.length) * 64);
  const wireBytes = concatBytes([messageBytes, sigBytes]);

  return {
    version: 1,
    feePayer,
    signerPubkeys: [...ws, ...rs],
    staticAddresses,
    numRequiredSignatures: ws.length + rs.length,
    numReadonlySignedAccounts: rs.length,
    numReadonlyUnsignedAccounts: rn.length,
    configMask,
    messageBytes,
    wireBytes,
    wireBase64: encodeBase64(wireBytes),
    txBytesLength: wireBytes.length,
    accountCount: staticAddresses.length,
    exceedsV1Limit: wireBytes.length > V1_MAX_TX_BYTES,
    exceedsAccountLimit: staticAddresses.length > V1_MAX_ACCOUNTS,
  };
}

export function parseTransactionV1(wire: Uint8Array): ParsedV1Transaction {
  if (wire.length < 42) throw new Error(`TransactionV1 too short: ${wire.length} bytes`);
  if (wire[0] !== V1_VERSION_PREFIX) {
    throw new Error(`Expected TransactionV1 prefix 0x81, got 0x${wire[0].toString(16)}`);
  }
  const numRequiredSignatures = wire[1];
  const numReadonlySignedAccounts = wire[2];
  const numReadonlyUnsignedAccounts = wire[3];
  if (numRequiredSignatures === 0) {
    throw new Error("TransactionV1 must require at least 1 signature");
  }
  const configMask = readU32le(wire, 4);
  const recentBlockhash = encodeBase58(wire.subarray(8, 40));
  const numInstructions = wire[40];
  const numAddresses = wire[41];
  if (numAddresses < numRequiredSignatures) {
    throw new Error(`TransactionV1 invalid address count ${numAddresses} < ${numRequiredSignatures}`);
  }

  let offset = 42;
  const addrEnd = offset + numAddresses * 32;
  if (wire.length < addrEnd + numRequiredSignatures * 64) {
    throw new Error("TransactionV1 truncated static addresses");
  }
  const staticAddresses: string[] = [];
  for (let i = 0; i < numAddresses; i++) {
    staticAddresses.push(encodeBase58(wire.subarray(offset, offset + 32)));
    offset += 32;
  }

  const config: V1Config = {};
  if ((configMask & V1_CFG_PRIORITY_FEE) === V1_CFG_PRIORITY_FEE) {
    if (offset + 8 > wire.length) throw new Error("TransactionV1 truncated priorityFee");
    config.priorityFeeLamports = readU64le(wire, offset);
    offset += 8;
  } else if ((configMask & 0x01) !== 0 || (configMask & 0x02) !== 0) {
    // Handle single-bit priority fee variants gracefully (4 bytes each in SIMD-0385)
    if ((configMask & 0x01) !== 0) {
      if (offset + 4 > wire.length) throw new Error("TransactionV1 truncated cfg bit 0");
      offset += 4;
    }
    if ((configMask & 0x02) !== 0) {
      if (offset + 4 > wire.length) throw new Error("TransactionV1 truncated cfg bit 1");
      offset += 4;
    }
  }
  if ((configMask & V1_CFG_CU_LIMIT) !== 0) {
    if (offset + 4 > wire.length) throw new Error("TransactionV1 truncated cuLimit");
    config.computeUnitLimit = readU32le(wire, offset);
    offset += 4;
  }
  if ((configMask & V1_CFG_LOADED_ACCOUNTS_DATA_SIZE) !== 0) {
    if (offset + 4 > wire.length) throw new Error("TransactionV1 truncated loadedAccountsDataSizeLimit");
    config.loadedAccountsDataSizeLimit = readU32le(wire, offset);
    offset += 4;
  }
  if ((configMask & V1_CFG_HEAP_SIZE) !== 0) {
    if (offset + 4 > wire.length) throw new Error("TransactionV1 truncated heapSize");
    config.heapSize = readU32le(wire, offset);
    offset += 4;
  }

  const headers: Array<{ pidIdx: number; numAccounts: number; dataLen: number }> = [];
  if (offset + numInstructions * 4 > wire.length) {
    throw new Error("TransactionV1 truncated instruction headers");
  }
  for (let i = 0; i < numInstructions; i++) {
    const pidIdx = wire[offset];
    const numAccounts = wire[offset + 1];
    const dataLen = readU16le(wire, offset + 2);
    offset += 4;
    if (pidIdx >= numAddresses) {
      throw new Error(`TransactionV1 instruction ${i} programIdIndex ${pidIdx} out of bounds`);
    }
    headers.push({ pidIdx, numAccounts, dataLen });
  }

  const instructions: ParsedV1Instruction[] = [];
  const programIdSet = new Set<string>();
  for (const h of headers) {
    if (offset + h.numAccounts + h.dataLen > wire.length) {
      throw new Error("TransactionV1 truncated instruction payload");
    }
    const accountIndices = Array.from(wire.subarray(offset, offset + h.numAccounts));
    offset += h.numAccounts;
    const data = wire.slice(offset, offset + h.dataLen);
    offset += h.dataLen;
    const programId = staticAddresses[h.pidIdx];
    programIdSet.add(programId);
    instructions.push({
      programIdIndex: h.pidIdx,
      programId,
      accountIndices,
      data,
    });
  }

  const messageEnd = offset;
  const expectedWireLen = messageEnd + numRequiredSignatures * 64;
  if (wire.length !== expectedWireLen) {
    throw new Error(
      `TransactionV1 length mismatch: got ${wire.length}, expected ${expectedWireLen} (msgEnd=${messageEnd}, sigs=${numRequiredSignatures})`,
    );
  }

  const signatures: Uint8Array[] = [];
  for (let s = 0; s < numRequiredSignatures; s++) {
    const start = messageEnd + s * 64;
    signatures.push(wire.slice(start, start + 64));
  }

  return {
    version: 1,
    numRequiredSignatures,
    numReadonlySignedAccounts,
    numReadonlyUnsignedAccounts,
    configMask,
    config,
    recentBlockhash,
    numInstructions,
    numAddresses,
    staticAddresses,
    signerPubkeys: staticAddresses.slice(0, numRequiredSignatures),
    feePayer: staticAddresses[0],
    instructions,
    programIds: Array.from(programIdSet),
    messageBytes: wire.slice(0, messageEnd),
    messageEnd,
    signatures,
    wireBytes: wire.slice(),
    txBytesLength: wire.length,
  };
}
