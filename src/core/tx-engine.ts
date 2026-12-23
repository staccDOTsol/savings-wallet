// Wire codec, multi-version signer (legacy / v0 0x80 / SIMD-0385 v1 0x81), and real RPC pre-sign simulator.
// Never fakes simulation results or silently drops existing ephemeral signatures.

import { Keypair, Transaction, VersionedTransaction } from "@solana/web3.js";
import {
  DEFAULT_RPC_URL,
  FALLBACK_RPC_URLS,
  HOLOSOL_TREASURY,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  decodeBase58,
  decodeBase64,
  encodeBase58,
  encodeBase64,
  labelProgram,
} from "./codec.ts";
import {
  V1_MAX_ACCOUNTS,
  V1_MAX_TX_BYTES,
  V1_VERSION_PREFIX,
  parseTransactionV1,
  type ParsedV1Transaction,
} from "./txv1.ts";

export type TxWireVersion = "legacy" | 0 | 1;

export interface DecodedTxSummary {
  version: TxWireVersion;
  prefixHex: string;
  byteLength: number;
  maxByteLength: number;
  accountCount: number;
  maxAccounts: number;
  feePayer: string;
  signerPubkeys: string[];
  numRequiredSignatures: number;
  staticAddresses: string[];
  programIds: string[];
  programLabels: Array<{ programId: string; label: string }>;
  recentBlockhash: string;
  hasHolosolRidealong: boolean;
  /** Which signer slots already have a non-zero 64B signature (e.g. ephemeral mints) */
  preSignedIndexes: number[];
  parsedV1?: ParsedV1Transaction;
}

export interface LamportDelta {
  address: string;
  label: string;
  beforeLamports: bigint;
  afterLamports: bigint;
  deltaLamports: bigint;
}

export interface TokenDelta {
  tokenAccount: string;
  mint: string;
  owner: string;
  program: "spl" | "token22";
  beforeAmount: bigint;
  afterAmount: bigint;
  deltaAmount: bigint;
  decimals?: number;
}

export interface SimulationResult {
  attempted: boolean;
  ok: boolean;
  version: TxWireVersion;
  unitsConsumed: number | null;
  err: string | null;
  logs: string[];
  programIds: string[];
  programLabels: Array<{ programId: string; label: string }>;
  lamportDeltas: LamportDelta[];
  tokenDeltas: TokenDelta[];
  payerDeltaLamports: bigint | null;
  swigDeltaLamports: bigint | null;
  hasUnexpectedOutflow: boolean;
  riskWarnings: string[];
  rpcUrl: string;
}

const PKCS8_ED25519_PREFIX = Uint8Array.from([
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06,
  0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20,
]);

const SPKI_ED25519_PREFIX = Uint8Array.from([
  0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65,
  0x70, 0x03, 0x21, 0x00,
]);

function readCompactU16(bytes: Uint8Array, offset: number): { value: number; next: number } {
  let value = 0;
  let shift = 0;
  let i = offset;
  while (i < bytes.length) {
    const b = bytes[i++];
    value |= (b & 0x7f) << shift;
    if ((b & 0x80) === 0) return { value, next: i };
    shift += 7;
    if (shift > 14) break;
  }
  throw new Error("Invalid compact-u16 length prefix");
}

function isZeroSig(sig: Uint8Array): boolean {
  for (let i = 0; i < sig.length; i++) {
    if (sig[i] !== 0) return false;
  }
  return true;
}

function readU64le(bytes: Uint8Array, offset: number): bigint {
  let out = 0n;
  for (let i = 7; i >= 0; i--) out = (out << 8n) | BigInt(bytes[offset + i]);
  return out;
}

function parseTokenAccount(bytes: Uint8Array): { mint: string; owner: string; amount: bigint } | null {
  // Only initialized or frozen accounts. Extended Token-2022 mints also exceed 165 bytes.
  if (bytes.length < 165 || (bytes.length > 165 && bytes[165] !== 2)) return null;
  if (bytes[108] !== 1 && bytes[108] !== 2) return null;
  return {
    mint: encodeBase58(bytes.subarray(0, 32)),
    owner: encodeBase58(bytes.subarray(32, 64)),
    amount: readU64le(bytes, 64),
  };
}

/**
 * Detect wire format strictly by inspecting the first byte(s) of a serialized Solana transaction.
 * - `0x81` => SIMD-0385 TransactionV1
 * - After compact-u16 signature count + S*64 sig bytes: `0x80` => Versioned v0, `< 0x80` => legacy
 */
export function detectTxVersion(wire: Uint8Array): TxWireVersion {
  if (wire.length < 2) throw new Error("Transaction bytes too short");
  if (wire[0] === V1_VERSION_PREFIX) return 1;
  const { value: sigCount, next } = readCompactU16(wire, 0);
  const msgStart = next + sigCount * 64;
  if (msgStart >= wire.length) throw new Error("Transaction truncated before message header");
  return wire[msgStart] === 0x80 ? 0 : "legacy";
}

export function decodeTxSummary(wire: Uint8Array): DecodedTxSummary {
  const version = detectTxVersion(wire);
  if (version === 1) {
    const parsed = parseTransactionV1(wire);
    const preSignedIndexes: number[] = [];
    parsed.signatures.forEach((sig, idx) => {
      if (!isZeroSig(sig)) preSignedIndexes.push(idx);
    });
    const labels = parsed.programIds.map((pid) => ({ programId: pid, label: labelProgram(pid) }));
    return {
      version: 1,
      prefixHex: "0x81",
      byteLength: wire.length,
      maxByteLength: V1_MAX_TX_BYTES,
      accountCount: parsed.numAddresses,
      maxAccounts: V1_MAX_ACCOUNTS,
      feePayer: parsed.feePayer,
      signerPubkeys: parsed.signerPubkeys,
      numRequiredSignatures: parsed.numRequiredSignatures,
      staticAddresses: parsed.staticAddresses,
      programIds: parsed.programIds,
      programLabels: labels,
      recentBlockhash: parsed.recentBlockhash,
      hasHolosolRidealong: parsed.staticAddresses.includes(HOLOSOL_TREASURY),
      preSignedIndexes,
      parsedV1: parsed,
    };
  }

  const vtx = VersionedTransaction.deserialize(wire);
  const msg = vtx.message;
  const staticKeys = msg.staticAccountKeys.map((k) => k.toBase58());
  const numReq = msg.header.numRequiredSignatures;
  const signerPubkeys = staticKeys.slice(0, numReq);
  const programIdSet = new Set<string>();
  for (const ix of msg.compiledInstructions) {
    const pid = staticKeys[ix.programIdIndex];
    if (pid) programIdSet.add(pid);
  }
  const programIds = Array.from(programIdSet);
  const preSignedIndexes: number[] = [];
  vtx.signatures.forEach((sig, idx) => {
    if (!isZeroSig(sig)) preSignedIndexes.push(idx);
  });

  return {
    version,
    prefixHex: version === 0 ? "0x80" : "legacy",
    byteLength: wire.length,
    maxByteLength: 1_232,
    accountCount: staticKeys.length,
    maxAccounts: 64,
    feePayer: staticKeys[0] ?? "",
    signerPubkeys,
    numRequiredSignatures: numReq,
    staticAddresses: staticKeys,
    programIds,
    programLabels: programIds.map((pid) => ({ programId: pid, label: labelProgram(pid) })),
    recentBlockhash: msg.recentBlockhash,
    hasHolosolRidealong: staticKeys.includes(HOLOSOL_TREASURY),
    preSignedIndexes,
  };
}

/**
 * Raw Ed25519 signing using Web Crypto API (works natively in Chrome/Brave, Firefox 129+, Node 20+).
 */
export async function signEd25519Bytes(keypair: Keypair, messageBytes: Uint8Array): Promise<Uint8Array> {
  const seed = keypair.secretKey.slice(0, 32);
  const pkcs8 = new Uint8Array(PKCS8_ED25519_PREFIX.length + 32);
  pkcs8.set(PKCS8_ED25519_PREFIX, 0);
  pkcs8.set(seed, PKCS8_ED25519_PREFIX.length);
  const key = await crypto.subtle.importKey("pkcs8", pkcs8, { name: "Ed25519" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("Ed25519", key, messageBytes as BufferSource);
  return new Uint8Array(sig);
}

/**
 * Raw Ed25519 signature verification using Web Crypto API.
 */
export async function verifyEd25519Bytes(
  pubkeyB58OrBytes: string | Uint8Array,
  messageBytes: Uint8Array,
  signature: Uint8Array,
): Promise<boolean> {
  const pubBytes = typeof pubkeyB58OrBytes === "string" ? decodeBase58(pubkeyB58OrBytes, 32) : pubkeyB58OrBytes;
  const spki = new Uint8Array(SPKI_ED25519_PREFIX.length + 32);
  spki.set(SPKI_ED25519_PREFIX, 0);
  spki.set(pubBytes, SPKI_ED25519_PREFIX.length);
  const key = await crypto.subtle.importKey("spki", spki, { name: "Ed25519" }, false, ["verify"]);
  return crypto.subtle.verify("Ed25519", key, signature as BufferSource, messageBytes as BufferSource);
}

/**
 * Sign any Solana wire transaction (`legacy`, `v0 0x80`, or `SIMD-0385 v1 0x81`).
 * Preserves ALL existing non-zero ephemeral signatures at their exact signer slots.
 */
export async function signWireTransaction(wire: Uint8Array, keypair: Keypair): Promise<Uint8Array> {
  const version = detectTxVersion(wire);
  const signerPk = keypair.publicKey.toBase58();

  if (version === 1) {
    const parsed = parseTransactionV1(wire);
    const signerIdx = parsed.signerPubkeys.indexOf(signerPk);
    if (signerIdx < 0) {
      throw new Error(`Signer ${signerPk} is not a required signer in this TransactionV1`);
    }
    const sig = await signEd25519Bytes(keypair, parsed.messageBytes);
    if (sig.length !== 64) throw new Error("Invalid Ed25519 signature length");
    // Clone full wire bytes so every other signer slot (ephemeral mints, vaults) stays intact.
    const out = Uint8Array.from(wire);
    out.set(sig, parsed.messageEnd + signerIdx * 64);
    return out;
  }

  if (version === 0) {
    const vtx = VersionedTransaction.deserialize(wire);
    const staticKeys = vtx.message.staticAccountKeys.map((k) => k.toBase58());
    const idx = staticKeys.slice(0, vtx.message.header.numRequiredSignatures).indexOf(signerPk);
    if (idx < 0) {
      throw new Error(`Signer ${signerPk} is not a required signer in this v0 transaction`);
    }
    // Preserve existing signatures explicitly — VersionedTransaction.sign([kp]) keeps other slots intact.
    vtx.sign([keypair]);
    return vtx.serialize();
  }

  // Legacy transaction
  const tx = Transaction.from(wire);
  const hasSigner = tx.signatures.some((s) => s.publicKey.toBase58() === signerPk);
  if (!hasSigner) {
    throw new Error(`Signer ${signerPk} is not a required signer in this legacy transaction`);
  }
  tx.partialSign(keypair);
  return tx.serialize({ requireAllSignatures: false, verifySignatures: false });
}

export async function signMessageWithKeypair(keypair: Keypair, message: Uint8Array): Promise<Uint8Array> {
  return signEd25519Bytes(keypair, message);
}

async function rpcRequest<T>(rpcUrl: string, method: string, params: unknown[]): Promise<T> {
  const res = await fetch(rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const json = (await res.json()) as { result?: T; error?: { message?: string; code?: number } };
  if (!res.ok || json.error) {
    throw new Error(json.error?.message || `RPC ${method} failed (${res.status})`);
  }
  return json.result as T;
}

async function rpcWithFallback<T>(
  primaryRpc: string,
  method: string,
  params: unknown[],
): Promise<{ result: T; rpcUrl: string }> {
  const urls = Array.from(new Set([primaryRpc, ...FALLBACK_RPC_URLS]));
  let lastErr: unknown = null;
  for (const url of urls) {
    try {
      const result = await rpcRequest<T>(url, method, params);
      return { result, rpcUrl: url };
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

export interface SimulateTxOptions {
  rpcUrl?: string;
  swigAddress?: string;
  /** Warn if feePayer loses more than this amount (default 0.5 SOL) */
  warnOutflowLamports?: bigint;
}

interface RpcAccountInfo {
  lamports: number;
  owner: string;
  data: [string, string] | string;
}

function accountBytes(acc: RpcAccountInfo | null | undefined): Uint8Array {
  if (!acc || !acc.data) return new Uint8Array(0);
  const b64 = Array.isArray(acc.data) ? acc.data[0] : acc.data;
  if (!b64) return new Uint8Array(0);
  try {
    return decodeBase64(b64);
  } catch {
    return new Uint8Array(0);
  }
}

// Read the mint from the same simulation snapshot, without another RPC or off-chain metadata.
function mintDecimals(acc: RpcAccountInfo | null | undefined, program: string): number | undefined {
  if (acc?.owner !== program) return undefined;
  const bytes = accountBytes(acc);
  const extended = program === TOKEN_2022_PROGRAM_ID && bytes.length > 165 && bytes[165] === 1;
  if ((bytes.length !== 82 && !extended) || bytes[45] !== 1) return undefined;
  return bytes[44];
}

/**
 * Real RPC pre-sign simulator returning exact lamport deltas, SPL/Token-2022 deltas,
 * labeled programs invoked, CU consumed, logs, errors, and risk warnings.
 */
export async function simulateTx(
  wire: Uint8Array,
  options: SimulateTxOptions = {},
): Promise<SimulationResult> {
  const summary = decodeTxSummary(wire);
  const primaryRpc = options.rpcUrl || DEFAULT_RPC_URL;
  const warnThreshold = options.warnOutflowLamports ?? 500_000_000n;

  // Watch payer, Swig PDA (if any), and up to 24 static non-program writable/token accounts (stay within RPC limits).
  const watchSet = new Set<string>();
  if (summary.feePayer) watchSet.add(summary.feePayer);
  if (options.swigAddress) watchSet.add(options.swigAddress);
  for (const addr of summary.staticAddresses) {
    if (watchSet.size >= 28) break;
    if (!summary.programIds.includes(addr)) watchSet.add(addr);
  }
  const watchAddresses = Array.from(watchSet);
  const wireB64 = encodeBase64(wire);

  const simConfig: Record<string, unknown> = {
    encoding: "base64",
    sigVerify: false,
    replaceRecentBlockhash: true,
    commitment: "processed",
    accounts: {
      encoding: "base64",
      addresses: watchAddresses,
    },
  };
  if (summary.version === 1) {
    simConfig.loadedAccountsDataSizeLimit = 67_108_864;
  }

  try {
    // Public Solana RPC nodes (e.g. publicnode) cap getMultipleAccounts at 10 accounts per call.
    const chunks: string[][] = [];
    for (let i = 0; i < watchAddresses.length; i += 10) {
      chunks.push(watchAddresses.slice(i, i + 10));
    }
    const [preChunks, { result: simResp, rpcUrl }] = await Promise.all([
      Promise.all(
        chunks.map((chunk) =>
          rpcWithFallback<{ value: Array<RpcAccountInfo | null> }>(primaryRpc, "getMultipleAccounts", [
            chunk,
            { encoding: "base64", commitment: "processed" },
          ]),
        ),
      ),
      rpcWithFallback<{
        value?: {
          err?: unknown;
          unitsConsumed?: number;
          logs?: string[];
          accounts?: Array<RpcAccountInfo | null>;
        };
      }>(primaryRpc, "simulateTransaction", [wireB64, simConfig]),
    ]);
    const preResp = { value: preChunks.flatMap((c) => c.result?.value ?? []) };

    const val = simResp?.value;
    if (!val) {
      return {
        attempted: true,
        ok: false,
        version: summary.version,
        unitsConsumed: null,
        err: "Empty simulation response from RPC",
        logs: [],
        programIds: summary.programIds,
        programLabels: summary.programLabels,
        lamportDeltas: [],
        tokenDeltas: [],
        payerDeltaLamports: null,
        swigDeltaLamports: null,
        hasUnexpectedOutflow: false,
        riskWarnings: ["Simulation returned empty response — inspect carefully before signing."],
        rpcUrl,
      };
    }

    const preAccounts = preResp?.value ?? [];
    const postAccounts = val.accounts ?? [];
    const lamportDeltas: LamportDelta[] = [];
    const tokenDeltas: TokenDelta[] = [];
    let payerDeltaLamports: bigint | null = null;
    let swigDeltaLamports: bigint | null = null;

    for (let i = 0; i < watchAddresses.length; i++) {
      const addr = watchAddresses[i];
      const pre = preAccounts[i] ?? null;
      const post = postAccounts[i] ?? null;
      const beforeLam = BigInt(pre?.lamports ?? 0);
      const afterLam = BigInt(post?.lamports ?? pre?.lamports ?? 0);
      const deltaLam = afterLam - beforeLam;

      if (addr === summary.feePayer) payerDeltaLamports = deltaLam;
      if (options.swigAddress && addr === options.swigAddress) swigDeltaLamports = deltaLam;

      if (deltaLam !== 0n || addr === summary.feePayer || addr === options.swigAddress) {
        lamportDeltas.push({
          address: addr,
          label:
            addr === summary.feePayer
              ? "Fee Payer"
              : addr === options.swigAddress
                ? "Swig Smart Account"
                : addr === HOLOSOL_TREASURY
                  ? "Holosol Treasury"
                  : `${addr.slice(0, 4)}…${addr.slice(-4)}`,
          beforeLamports: beforeLam,
          afterLamports: afterLam,
          deltaLamports: deltaLam,
        });
      }

      const owner = post?.owner ?? pre?.owner ?? "";
      if (owner === TOKEN_PROGRAM_ID || owner === TOKEN_2022_PROGRAM_ID) {
        const preParsed = parseTokenAccount(accountBytes(pre));
        const postParsed = parseTokenAccount(accountBytes(post));
        if (preParsed || postParsed) {
          const beforeAmt = preParsed?.amount ?? 0n;
          const afterAmt = postParsed?.amount ?? beforeAmt;
          const deltaAmt = afterAmt - beforeAmt;
          if (deltaAmt !== 0n) {
            const mint = (postParsed ?? preParsed)!.mint;
            const mintIndex = watchAddresses.indexOf(mint);
            tokenDeltas.push({
              tokenAccount: addr,
              mint,
              decimals: mintDecimals(postAccounts[mintIndex] ?? preAccounts[mintIndex], owner),
              owner: (postParsed ?? preParsed)!.owner,
              program: owner === TOKEN_2022_PROGRAM_ID ? "token22" : "spl",
              beforeAmount: beforeAmt,
              afterAmount: afterAmt,
              deltaAmount: deltaAmt,
            });
          }
        }
      }
    }

    const ok = val.err === null || val.err === undefined;
    const riskWarnings: string[] = [];
    let hasUnexpectedOutflow = false;
    if (!ok) {
      riskWarnings.push(`Simulation failed: ${JSON.stringify(val.err)}`);
    }
    if (payerDeltaLamports !== null && payerDeltaLamports < -warnThreshold) {
      hasUnexpectedOutflow = true;
      riskWarnings.push(`Large SOL outflow: ${(Number(payerDeltaLamports) / 1e9).toFixed(4)} SOL`);
    }
    if (swigDeltaLamports !== null && swigDeltaLamports < -warnThreshold) {
      hasUnexpectedOutflow = true;
      riskWarnings.push(`Large Swig PDA outflow: ${(Number(swigDeltaLamports) / 1e9).toFixed(4)} SOL`);
    }
    if (summary.byteLength > summary.maxByteLength) {
      riskWarnings.push(`Tx exceeds ${summary.maxByteLength} B limit (${summary.byteLength} B)`);
    }

    return {
      attempted: true,
      ok,
      version: summary.version,
      unitsConsumed: typeof val.unitsConsumed === "number" ? val.unitsConsumed : null,
      err: ok ? null : JSON.stringify(val.err),
      logs: Array.isArray(val.logs) ? val.logs.slice(-24) : [],
      programIds: summary.programIds,
      programLabels: summary.programLabels,
      lamportDeltas,
      tokenDeltas,
      payerDeltaLamports,
      swigDeltaLamports,
      hasUnexpectedOutflow,
      riskWarnings,
      rpcUrl,
    };
  } catch (e) {
    return {
      attempted: true,
      ok: false,
      version: summary.version,
      unitsConsumed: null,
      err: e instanceof Error ? e.message : String(e),
      logs: [],
      programIds: summary.programIds,
      programLabels: summary.programLabels,
      lamportDeltas: [],
      tokenDeltas: [],
      payerDeltaLamports: null,
      swigDeltaLamports: null,
      hasUnexpectedOutflow: false,
      riskWarnings: [e instanceof Error ? e.message : "RPC simulation unavailable"],
      rpcUrl: primaryRpc,
    };
  }
}

export async function sendAndConfirmWire(
  signedWire: Uint8Array,
  rpcUrl: string = DEFAULT_RPC_URL,
  maxAttempts = 25,
): Promise<{ signature: string; slot: number; rpcUrl: string }> {
  const b64 = encodeBase64(signedWire);
  const { result: sig, rpcUrl: usedRpc } = await rpcWithFallback<string>(rpcUrl, "sendTransaction", [
    b64,
    { encoding: "base64", preflightCommitment: "confirmed", maxRetries: 3 },
  ]);
  if (!sig) throw new Error("RPC sendTransaction returned empty signature");

  for (let i = 0; i < maxAttempts; i++) {
    const st = await rpcRequest<{
      value?: Array<{ slot?: number; err?: unknown; confirmationStatus?: string } | null>;
    }>(usedRpc, "getSignatureStatuses", [[sig], { searchTransactionHistory: false }]);
    const item = st?.value?.[0];
    if (item) {
      if (item.err) throw new Error(`Transaction failed on-chain: ${JSON.stringify(item.err)}`);
      if (item.confirmationStatus === "confirmed" || item.confirmationStatus === "finalized") {
        return { signature: sig, slot: item.slot ?? 0, rpcUrl: usedRpc };
      }
    }
    await new Promise((r) => setTimeout(r, 1200));
  }
  throw new Error(`Sent ${sig} — confirmation pending. Verify on Solscan before retrying.`);
}

export async function fetchRecentBlockhash(rpcUrl: string = DEFAULT_RPC_URL): Promise<string> {
  const { result } = await rpcWithFallback<{ value: { blockhash: string } }>(
    rpcUrl,
    "getLatestBlockhash",
    [{ commitment: "confirmed" }],
  );
  return result.value.blockhash;
}
