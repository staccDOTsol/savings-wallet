// Real Swig Smart Account SDK Adapter wrapping @swig-wallet/classic 3.0.0.
// ALL on-chain rules go directly through swigypWHEksbC64pWKwah1WTeh9JXwx8H1rJHLdbQMB.
// ZERO homemade custody programs. Zero guessed API names.

import {
  Actions,
  AuthorityType,
  SolPublicKey,
  SWIG_PROGRAM_ADDRESS,
  createEd25519AuthorityInfo,
  createEd25519SessionAuthorityInfo,
  createSecp256r1AuthorityInfo,
  createSecp256r1SessionAuthorityInfo,
  fetchNullableSwig,
  fetchSwig,
  findSwigPda,
  getAddAuthorityInstructions,
  getCreateSessionInstructions,
  getCreateSwigInstruction,
  getRemoveAuthorityInstructions,
  getSignInstructions,
  getSwigWalletAddress,
  type CreateAuthorityInfo,
  type Role,
  type Swig,
} from "@swig-wallet/classic";
import { ACTION_HEADER_LENGTH, Permission, getActionHeaderDecoder } from "@swig-wallet/coder";
import {
  Connection,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import {
  DEFAULT_RPC_URL,
  JUPITER_V6_PROGRAM_ID,
  LP_ZAP_PROGRAM_ID,
  ORCA_WHIRLPOOL_PROGRAM_ID,
  SWIG_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  TOROSOL_MINT,
  decodeHex,
  encodeBase58,
  labelProgram,
} from "./codec.ts";
import { compileUnsignedTransactionV1, type V1Config } from "./txv1.ts";

export { SWIG_PROGRAM_ID, SWIG_PROGRAM_ADDRESS };

/** ~2.5 slots/sec on Solana => 216,000 slots ≈ 24 hours */
export const SLOTS_PER_24H = 216_000n;
/** Conservative rent estimate displayed truthfully before creating a Swig PDA on mainnet */
export const EST_CREATE_SWIG_RENT_LAMPORTS = 3_500_000n;

export type SwigPresetId = "daily_sol_cap" | "swap_lock_only" | "session_24h" | "recovery";

export interface DecodedSolLimit {
  kind: "once" | "recurring";
  remainingLamports: string;
  recurringAmountLamports?: string;
  windowSlots?: string;
  lastResetSlot?: string;
  destination?: string;
}

export interface DecodedTokenLimit {
  kind: "once" | "recurring";
  mint: string;
  remainingAtomic: string;
  recurringAmountAtomic?: string;
  windowSlots?: string;
  lastResetSlot?: string;
}

export interface DecodedSwigRole {
  id: number;
  authorityType: string;
  isSessionBased: boolean;
  authorityAddress: string;
  signerAddress: string;
  sessionKey?: string;
  expirationSlot?: string;
  maxDurationSlots?: string;
  isRoot: boolean;
  canManageAuthority: boolean;
  canCloseSwig: boolean;
  programAll: boolean;
  programCurated: boolean;
  allowedPrograms: Array<{ programId: string; label: string }>;
  solLimits: DecodedSolLimit[];
  tokenLimits: DecodedTokenLimit[];
  rawPermissions: string[];
  actionCount: number;
}

export interface SwigAccountState {
  exists: boolean;
  swigAddress: string;
  walletAddress: string | null;
  accountVersion: string | null;
  programId: string;
  balanceLamports: string;
  roles: DecodedSwigRole[];
  fetchedAt: number;
  slot: number | null;
  rpcUrl: string;
}

export interface PortfolioTokenBalance {
  tokenAccount: string;
  mint: string;
  amountAtomic: string;
  decimals: number;
  uiAmount: string;
  program: "spl" | "token22";
  isToroSol: boolean;
  isNft: boolean;
}

export interface PortfolioSnapshot {
  owner: string;
  solLamports: string;
  solUi: number;
  tokens: PortfolioTokenBalance[];
  nftCount: number;
  toroSolUi: number;
  rpcUrl: string;
}

export function deriveSwigPdaFromId(swigId32: Uint8Array): string {
  if (swigId32.length !== 32) throw new Error("Swig ID must be exactly 32 bytes");
  return findSwigPda(swigId32).toBase58();
}

export async function deriveSwigIdFromOwner(ownerPubkey: string): Promise<Uint8Array> {
  const bytes = new PublicKey(ownerPubkey).toBytes();
  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array([...new TextEncoder().encode("swig-lping-v1:"), ...bytes]));
  return new Uint8Array(digest);
}

function readU64le(buf: Uint8Array, off: number): bigint {
  let out = 0n;
  for (let i = 7; i >= 0; i--) out = (out << 8n) | BigInt(buf[off + i]);
  return out;
}

function authorityTypeName(t: AuthorityType): string {
  switch (t) {
    case AuthorityType.Ed25519:
      return "Ed25519";
    case AuthorityType.Ed25519Session:
      return "Ed25519 Session";
    case AuthorityType.Secp256k1:
      return "Secp256k1";
    case AuthorityType.Secp256k1Session:
      return "Secp256k1 Session";
    case AuthorityType.Secp256r1:
      return "Passkey (secp256r1)";
    case AuthorityType.Secp256r1Session:
      return "Passkey Session (secp256r1)";
    case AuthorityType.ProgramExec:
      return "ProgramExec";
    case AuthorityType.ProgramExecSession:
      return "ProgramExec Session";
    default:
      return "Unknown";
  }
}

function decodeRawActions(rawBytes: Uint8Array): {
  programAll: boolean;
  programCurated: boolean;
  allowedPrograms: Array<{ programId: string; label: string }>;
  solLimits: DecodedSolLimit[];
  tokenLimits: DecodedTokenLimit[];
  rawPermissions: string[];
} {
  const decoder = getActionHeaderDecoder();
  let programAll = false;
  let programCurated = false;
  const allowedPrograms: Array<{ programId: string; label: string }> = [];
  const solLimits: DecodedSolLimit[] = [];
  const tokenLimits: DecodedTokenLimit[] = [];
  const rawPermissions: string[] = [];

  let offset = 0;
  while (offset + ACTION_HEADER_LENGTH <= rawBytes.length) {
    const hdr = decoder.decode(rawBytes.subarray(offset));
    if (hdr.boundary <= offset || hdr.boundary > rawBytes.length) break;
    const payload = rawBytes.subarray(offset + ACTION_HEADER_LENGTH, hdr.boundary);
    const permName = Permission[hdr.permission] ?? `Perm(${hdr.permission})`;
    rawPermissions.push(permName);

    switch (hdr.permission) {
      case Permission.ProgramAll:
        programAll = true;
        break;
      case Permission.ProgramCurated:
        programCurated = true;
        break;
      case Permission.Program:
        if (payload.length >= 32) {
          const pid = encodeBase58(payload.subarray(0, 32));
          allowedPrograms.push({ programId: pid, label: labelProgram(pid) });
        }
        break;
      case Permission.SolLimit:
        if (payload.length >= 8) {
          solLimits.push({ kind: "once", remainingLamports: readU64le(payload, 0).toString() });
        }
        break;
      case Permission.SolRecurringLimit:
        // Verified byte layout: recurringAmount(0), window(8), lastReset(16), currentAmount(24)
        if (payload.length >= 32) {
          solLimits.push({
            kind: "recurring",
            recurringAmountLamports: readU64le(payload, 0).toString(),
            windowSlots: readU64le(payload, 8).toString(),
            lastResetSlot: readU64le(payload, 16).toString(),
            remainingLamports: readU64le(payload, 24).toString(),
          });
        }
        break;
      case Permission.SolDestinationLimit:
        if (payload.length >= 40) {
          solLimits.push({
            kind: "once",
            destination: encodeBase58(payload.subarray(0, 32)),
            remainingLamports: readU64le(payload, 32).toString(),
          });
        }
        break;
      case Permission.SolRecurringDestinationLimit:
        if (payload.length >= 64) {
          solLimits.push({
            kind: "recurring",
            destination: encodeBase58(payload.subarray(0, 32)),
            recurringAmountLamports: readU64le(payload, 32).toString(),
            windowSlots: readU64le(payload, 40).toString(),
            lastResetSlot: readU64le(payload, 48).toString(),
            remainingLamports: readU64le(payload, 56).toString(),
          });
        }
        break;
      case Permission.TokenLimit:
        if (payload.length >= 40) {
          tokenLimits.push({
            kind: "once",
            mint: encodeBase58(payload.subarray(0, 32)),
            remainingAtomic: readU64le(payload, 32).toString(),
          });
        }
        break;
      case Permission.TokenRecurringLimit:
        // Verified byte layout: mint(0..32), window(32), limit(40), currentAmount(48), lastReset(56)
        if (payload.length >= 64) {
          tokenLimits.push({
            kind: "recurring",
            mint: encodeBase58(payload.subarray(0, 32)),
            windowSlots: readU64le(payload, 32).toString(),
            recurringAmountAtomic: readU64le(payload, 40).toString(),
            remainingAtomic: readU64le(payload, 48).toString(),
            lastResetSlot: readU64le(payload, 56).toString(),
          });
        }
        break;
      default:
        break;
    }
    offset = hdr.boundary;
  }

  return { programAll, programCurated, allowedPrograms, solLimits, tokenLimits, rawPermissions };
}

export function decodeRole(role: Role): DecodedSwigRole {
  const decoded = decodeRawActions(role.actions.bytes());
  const isSession = role.isSessionBased();
  let sessionKey: string | undefined;
  let expirationSlot: string | undefined;
  let maxDurationSlots: string | undefined;
  if (isSession) {
    const auth = role.authority as {
      sessionKey?: PublicKey | { toString(): string };
      expirySlot?: bigint;
      maxDuration?: bigint;
    };
    sessionKey = auth.sessionKey?.toString();
    expirationSlot = auth.expirySlot !== undefined ? auth.expirySlot.toString() : undefined;
    maxDurationSlots = auth.maxDuration !== undefined ? auth.maxDuration.toString() : undefined;
  }
  return {
    id: role.id,
    authorityType: authorityTypeName(role.authorityType),
    isSessionBased: isSession,
    authorityAddress: role.authority.addressString,
    signerAddress: role.authority.signerAddressString,
    sessionKey,
    expirationSlot,
    maxDurationSlots,
    isRoot: role.actions.isRoot(),
    canManageAuthority: role.actions.canManageAuthority(),
    canCloseSwig: role.actions.canCloseSwigAuthority(),
    programAll: decoded.programAll,
    programCurated: decoded.programCurated,
    allowedPrograms: decoded.allowedPrograms,
    solLimits: decoded.solLimits,
    tokenLimits: decoded.tokenLimits,
    rawPermissions: decoded.rawPermissions,
    actionCount: role.actions.count,
  };
}

export async function fetchSwigState(
  swigAddress: string,
  rpcUrl: string = DEFAULT_RPC_URL,
): Promise<SwigAccountState> {
  const conn = new Connection(rpcUrl, "confirmed");
  const pk = new PublicKey(swigAddress);
  const [swig, bal, slot] = await Promise.all([
    fetchNullableSwig(conn, pk, "confirmed"),
    conn.getBalance(pk, "confirmed").catch(() => 0),
    conn.getSlot("confirmed").catch(() => null),
  ]);

  if (!swig) {
    return {
      exists: false,
      swigAddress,
      walletAddress: null,
      accountVersion: null,
      programId: SWIG_PROGRAM_ID,
      balanceLamports: String(bal),
      roles: [],
      fetchedAt: Date.now(),
      slot,
      rpcUrl,
    };
  }

  const walletAddr = await getSwigWalletAddress(swig).then((p) => p.toBase58()).catch(() => swigAddress);
  return {
    exists: true,
    swigAddress,
    walletAddress: walletAddr,
    accountVersion: swig.accountVersion(),
    programId: SWIG_PROGRAM_ID,
    balanceLamports: String(bal),
    roles: swig.roles.map(decodeRole),
    fetchedAt: Date.now(),
    slot,
    rpcUrl,
  };
}

export function buildActionsFromPreset(
  preset: SwigPresetId,
  options: {
    solCapLamports?: bigint;
    windowSlots?: bigint;
    programIds?: string[];
    destination?: string;
  } = {},
): Actions {
  const windowSlots = options.windowSlots ?? SLOTS_PER_24H;
  switch (preset) {
    case "daily_sol_cap": {
      const cap = options.solCapLamports ?? 100_000_000n; // 0.1 SOL / 24h
      const b = Actions.set().solRecurringLimit({ recurringAmount: cap, window: windowSlots });
      if (options.destination) {
        return Actions.set()
          .solRecurringDestinationLimit({
            recurringAmount: cap,
            window: windowSlots,
            destination: new PublicKey(options.destination),
          })
          .get();
      }
      return b.get();
    }
    case "swap_lock_only": {
      const pids = options.programIds ?? [
        LP_ZAP_PROGRAM_ID,
        ORCA_WHIRLPOOL_PROGRAM_ID,
        JUPITER_V6_PROGRAM_ID,
      ];
      let b = Actions.set();
      for (const pid of pids) {
        b = b.programLimit({ programId: new PublicKey(pid) });
      }
      if (options.solCapLamports && options.solCapLamports > 0n) {
        b = b.solRecurringLimit({ recurringAmount: options.solCapLamports, window: windowSlots });
      }
      return b.get();
    }
    case "session_24h": {
      const cap = options.solCapLamports ?? 250_000_000n; // 0.25 SOL / 24h
      const pids = options.programIds ?? [
        LP_ZAP_PROGRAM_ID,
        ORCA_WHIRLPOOL_PROGRAM_ID,
        JUPITER_V6_PROGRAM_ID,
      ];
      let b = Actions.set().solRecurringLimit({ recurringAmount: cap, window: windowSlots });
      for (const pid of pids) {
        b = b.programLimit({ programId: new PublicKey(pid) });
      }
      return b.get();
    }
    case "recovery":
      return Actions.set().manageAuthority().get();
  }
}

export function buildAuthorityInfo(params: {
  kind: "ed25519" | "ed25519_session" | "secp256r1" | "secp256r1_session";
  pubkey: string;
  maxSessionDurationSlots?: bigint;
  sessionKey?: string;
}): CreateAuthorityInfo {
  const dur = params.maxSessionDurationSlots ?? SLOTS_PER_24H;
  if (params.kind === "ed25519") {
    return createEd25519AuthorityInfo(new PublicKey(params.pubkey));
  }
  if (params.kind === "ed25519_session") {
    return createEd25519SessionAuthorityInfo(
      new PublicKey(params.pubkey),
      dur,
      params.sessionKey ? new SolPublicKey(params.sessionKey) : undefined,
    );
  }
  const compressed = decodeHex(params.pubkey);
  if (params.kind === "secp256r1") {
    return createSecp256r1AuthorityInfo(compressed);
  }
  return createSecp256r1SessionAuthorityInfo(
    compressed,
    dur,
    params.sessionKey ? new PublicKey(params.sessionKey) : undefined,
  );
}

function toWireV0(
  payer: PublicKey,
  blockhash: string,
  instructions: TransactionInstruction[],
): Uint8Array {
  const msg = new TransactionMessage({
    payerKey: payer,
    recentBlockhash: blockhash,
    instructions,
  }).compileToV0Message();
  return new VersionedTransaction(msg).serialize();
}

const DEFAULT_SWIG_V1_CONFIG: V1Config = {
  computeUnitLimit: 400_000,
  loadedAccountsDataSizeLimit: 67_108_864,
};

function toWireV1(
  payer: string,
  blockhash: string,
  instructions: TransactionInstruction[],
  v1Config?: V1Config,
): Uint8Array {
  const merged: V1Config = {
    ...DEFAULT_SWIG_V1_CONFIG,
    ...v1Config,
    computeUnitLimit: Math.min(
      1_400_000,
      Math.max(v1Config?.computeUnitLimit ?? 0, DEFAULT_SWIG_V1_CONFIG.computeUnitLimit!),
    ),
    loadedAccountsDataSizeLimit: Math.min(
      67_108_864,
      Math.max(
        v1Config?.loadedAccountsDataSizeLimit ?? 0,
        DEFAULT_SWIG_V1_CONFIG.loadedAccountsDataSizeLimit!,
      ),
    ),
  };
  return compileUnsignedTransactionV1(
    payer,
    blockhash,
    instructions.map((ix) => ({
      programId: ix.programId.toBase58(),
      keys: ix.keys.map((k) => ({
        address: k.pubkey.toBase58(),
        isSigner: k.isSigner,
        isWritable: k.isWritable,
      })),
      data: ix.data,
    })),
    merged,
  ).wireBytes;
}

export async function createSwig(args: {
  payer: string;
  swigId?: Uint8Array;
  rootAuthority: CreateAuthorityInfo;
  rpcUrl?: string;
  format?: "v0" | "v1";
}): Promise<{
  swigId: Uint8Array;
  swigAddress: string;
  instruction: TransactionInstruction;
  wireBytes: Uint8Array;
  estimatedRentLamports: string;
}> {
  const swigId = args.swigId ?? (await deriveSwigIdFromOwner(args.payer));
  const swigAddress = deriveSwigPdaFromId(swigId);
  const payerPk = new PublicKey(args.payer);
  const ix = await getCreateSwigInstruction({
    payer: payerPk,
    id: swigId,
    actions: Actions.set().all().get(),
    authorityInfo: args.rootAuthority,
  });
  const conn = new Connection(args.rpcUrl || DEFAULT_RPC_URL, "confirmed");
  const { blockhash } = await conn.getLatestBlockhash("confirmed");
  const wireBytes =
    args.format === "v1"
      ? toWireV1(args.payer, blockhash, [ix])
      : toWireV0(payerPk, blockhash, [ix]);
  return {
    swigId,
    swigAddress,
    instruction: ix,
    wireBytes,
    estimatedRentLamports: EST_CREATE_SWIG_RENT_LAMPORTS.toString(),
  };
}

export async function buildAddRoleTx(args: {
  swigAddress: string;
  payer: string;
  actingRoleId: number;
  newAuthorityInfo: CreateAuthorityInfo;
  actions: Actions;
  rpcUrl?: string;
  swig?: Swig;
  format?: "v0" | "v1";
}): Promise<{ instructions: TransactionInstruction[]; wireBytes: Uint8Array }> {
  const conn = new Connection(args.rpcUrl || DEFAULT_RPC_URL, "confirmed");
  const swig = args.swig ?? (await fetchSwig(conn, new PublicKey(args.swigAddress), { commitment: "confirmed" }));
  const payerPk = new PublicKey(args.payer);
  const instructions = await getAddAuthorityInstructions(
    swig,
    args.actingRoleId,
    args.newAuthorityInfo,
    args.actions,
    { payer: payerPk },
  );
  const { blockhash } = await conn.getLatestBlockhash("confirmed");
  const wireBytes =
    args.format === "v1"
      ? toWireV1(args.payer, blockhash, instructions)
      : toWireV0(payerPk, blockhash, instructions);
  return { instructions, wireBytes };
}

export async function buildRemoveRoleTx(args: {
  swigAddress: string;
  payer: string;
  actingRoleId: number;
  roleToRemoveId: number;
  rpcUrl?: string;
  swig?: Swig;
  format?: "v0" | "v1";
}): Promise<{ instructions: TransactionInstruction[]; wireBytes: Uint8Array }> {
  const conn = new Connection(args.rpcUrl || DEFAULT_RPC_URL, "confirmed");
  const swig = args.swig ?? (await fetchSwig(conn, new PublicKey(args.swigAddress), { commitment: "confirmed" }));
  const payerPk = new PublicKey(args.payer);
  const instructions = await getRemoveAuthorityInstructions(
    swig,
    args.actingRoleId,
    args.roleToRemoveId,
    { payer: payerPk },
  );
  const { blockhash } = await conn.getLatestBlockhash("confirmed");
  const wireBytes =
    args.format === "v1"
      ? toWireV1(args.payer, blockhash, instructions)
      : toWireV0(payerPk, blockhash, instructions);
  return { instructions, wireBytes };
}

export async function buildCreateSessionTx(args: {
  swigAddress: string;
  payer: string;
  roleId: number;
  sessionKey: string;
  durationSlots?: bigint;
  rpcUrl?: string;
  swig?: Swig;
  format?: "v0" | "v1";
}): Promise<{ instructions: TransactionInstruction[]; wireBytes: Uint8Array }> {
  const conn = new Connection(args.rpcUrl || DEFAULT_RPC_URL, "confirmed");
  const swig = args.swig ?? (await fetchSwig(conn, new PublicKey(args.swigAddress), { commitment: "confirmed" }));
  const payerPk = new PublicKey(args.payer);
  const instructions = await getCreateSessionInstructions(
    swig,
    args.roleId,
    new PublicKey(args.sessionKey),
    args.durationSlots ?? SLOTS_PER_24H,
    { payer: payerPk },
  );
  const { blockhash } = await conn.getLatestBlockhash("confirmed");
  const wireBytes =
    args.format === "v1"
      ? toWireV1(args.payer, blockhash, instructions)
      : toWireV0(payerPk, blockhash, instructions);
  return { instructions, wireBytes };
}

export async function buildSwigSignTx(args: {
  swigAddress: string;
  payer: string;
  roleId: number;
  innerInstructions: TransactionInstruction[];
  rpcUrl?: string;
  swig?: Swig;
  withSubAccount?: boolean;
  format?: "v0" | "v1";
  v1Config?: V1Config;
}): Promise<{ instructions: TransactionInstruction[]; wireBytes: Uint8Array }> {
  const conn = new Connection(args.rpcUrl || DEFAULT_RPC_URL, "confirmed");
  const swig = args.swig ?? (await fetchSwig(conn, new PublicKey(args.swigAddress), { commitment: "confirmed" }));
  const payerPk = new PublicKey(args.payer);
  const instructions = await getSignInstructions(
    swig,
    args.roleId,
    args.innerInstructions,
    args.withSubAccount ?? false,
    { payer: payerPk },
  );
  const { blockhash } = await conn.getLatestBlockhash("confirmed");
  const wireBytes =
    args.format === "v1"
      ? toWireV1(args.payer, blockhash, instructions, args.v1Config)
      : toWireV0(payerPk, blockhash, instructions);
  return { instructions, wireBytes };
}

export async function buildDirectSolTransferTx(args: {
  from: string;
  to: string;
  lamports: bigint;
  swigAddress?: string;
  roleId?: number;
  rpcUrl?: string;
  format?: "v0" | "v1";
}): Promise<Uint8Array> {
  const conn = new Connection(args.rpcUrl || DEFAULT_RPC_URL, "confirmed");
  if (args.swigAddress && args.roleId !== undefined) {
    const swig = await fetchSwig(conn, new PublicKey(args.swigAddress), { commitment: "confirmed" });
    const walletPk = await getSwigWalletAddress(swig);
    const ix = SystemProgram.transfer({
      fromPubkey: walletPk,
      toPubkey: new PublicKey(args.to),
      lamports: Number(args.lamports),
    });
    const built = await buildSwigSignTx({
      swigAddress: args.swigAddress,
      payer: args.from,
      roleId: args.roleId,
      innerInstructions: [ix],
      swig,
      rpcUrl: args.rpcUrl,
      format: args.format,
    });
    return built.wireBytes;
  }
  const ix = SystemProgram.transfer({
    fromPubkey: new PublicKey(args.from),
    toPubkey: new PublicKey(args.to),
    lamports: Number(args.lamports),
  });
  const { blockhash } = await conn.getLatestBlockhash("confirmed");
  return args.format === "v1"
    ? toWireV1(args.from, blockhash, [ix])
    : toWireV0(new PublicKey(args.from), blockhash, [ix]);
}

export async function fetchPortfolioSnapshot(
  owner: string,
  rpcUrl: string = DEFAULT_RPC_URL,
): Promise<PortfolioSnapshot> {
  const conn = new Connection(rpcUrl, "confirmed");
  const ownerPk = new PublicKey(owner);
  const [bal, splRes, t22Res] = await Promise.all([
    conn.getBalance(ownerPk, "confirmed"),
    conn
      .getParsedTokenAccountsByOwner(ownerPk, { programId: new PublicKey(TOKEN_PROGRAM_ID) })
      .catch(() => ({ value: [] })),
    conn
      .getParsedTokenAccountsByOwner(ownerPk, { programId: new PublicKey(TOKEN_2022_PROGRAM_ID) })
      .catch(() => ({ value: [] })),
  ]);

  const mapParsed = (
    items: typeof splRes.value,
    program: "spl" | "token22",
  ): PortfolioTokenBalance[] =>
    items
      .map((item) => {
        const parsed = item.account.data.parsed as {
          info?: {
            mint?: string;
            tokenAmount?: { amount?: string; decimals?: number; uiAmountString?: string };
          };
        };
        const mint = parsed?.info?.mint ?? "";
        const amountAtomic = parsed?.info?.tokenAmount?.amount ?? "0";
        const decimals = parsed?.info?.tokenAmount?.decimals ?? 0;
        const uiAmount = parsed?.info?.tokenAmount?.uiAmountString ?? "0";
        if (!mint || amountAtomic === "0") return null;
        return {
          tokenAccount: item.pubkey.toBase58(),
          mint,
          amountAtomic,
          decimals,
          uiAmount,
          program,
          isToroSol: mint === TOROSOL_MINT,
          isNft: decimals === 0 && amountAtomic === "1",
        };
      })
      .filter((x): x is PortfolioTokenBalance => x !== null);

  const tokens = [
    ...mapParsed(splRes.value, "spl"),
    ...mapParsed(t22Res.value, "token22"),
  ].sort((a, b) => Number(b.isToroSol) - Number(a.isToroSol) || Number(b.isNft) - Number(a.isNft));

  const toro = tokens.find((t) => t.isToroSol);
  return {
    owner,
    solLamports: String(bal),
    solUi: bal / 1e9,
    tokens,
    nftCount: tokens.filter((t) => t.isNft).length,
    toroSolUi: toro ? Number(toro.uiAmount) : 0,
    rpcUrl,
  };
}
