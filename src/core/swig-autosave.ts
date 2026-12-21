// Atomic Auto-Save side-by-side append builder for Swig signV2 0x81 transactions.
// Wraps lp-zap (ETZVHjJs...) Tag 3 `swap_and_lock_v2` with a Memo noop step inside the
// SAME Swig signV2 transaction as any Jupiter swap, staying at CPI depth 4:
//   [1] Swig -> [2] JUP6 -> [3] DEX -> [4] Token
//   [1] Swig -> [2] lp-zap (Memo noop) -> [3] Orca Whirlpool DNxvuj9c -> [4] Token
// Automatically reuses an existing user-owned Orca T22 Position NFT on DNxvuj9c when present
// (0 extra rent, 0 ephemeral signers). On first-ever lock, opens a real wallet-owned T22 NFT.

import { Connection, Keypair, PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import {
  ATA_PROGRAM_ID,
  LP_ZAP_PROGRAM_ID,
  MEMO_PROGRAM_ID,
  ORCA_WHIRLPOOL_PROGRAM_ID,
  SOL_MINT,
  SYSTEM_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  USDC_MINT,
  ataAddress,
  decodeBase58,
  encodeBase58,
  pdaAddress,
} from "./codec.ts";

const TAG_SWAP_LOCK_V2 = 3;
const FLAG_ADAPTIVE = 0x01;
const FLAG_IN_IS_A = 0x02;
const FLAG_REUSE_IN_USER_POS = 0x04;
const FLAG_SKIP_POS_METADATA = 0x80;

export const FLAGSHIP_WP_CONFIG = "12yTE48QR6bGK4EMcyY8XsARbX1TRTEbwHYSuuxR1Hp8";
export const FLAGSHIP_WP_ADDRESS = "DNxvuj9ceC5TpA5tr3KPnuS7byHCgif8uoZod1bMTeWz";
export const FLAGSHIP_WP_TICK_SPACING = 128;
export const FLAGSHIP_WP_VAULT_A = "6QYHvWL9GemfmBVh1MYxifhFUMXCbUuxXcpLTdxaDjh5";
export const FLAGSHIP_WP_VAULT_B = "38KFGDMuLWuLiqURKr9MobMqdctPqgwgkW8h4qG2YBer";
export const RAKE_VAULT_PDA = "C3t8zErsavJ2ZRQtyRwxSMoQpdmFRRkLUdMhJxYua6UZ";
export const WP_NFT_UPDATE_AUTH_ID = "3axbTs2z5GBy6usVbNVoqEgZMng3vZvMnAoX29BFfwhr";

const RAKE_A_POS = "GsAC2zxDkgF7vdC3A3QhomS62Wq4CzzLVmN8TDdqMRMc";
const RAKE_A_POS_ATA = "GwU9hrAs9Tbu2HUDbyFactcf8yVYNKJ9sn9WRHZY3yxw";
const RAKE_A_TA_LO = "EL2sGKqeXAuB2pxLuxxU3EYHqNRwBMSA9Xkd3jJ8u88P";
const RAKE_A_TA_HI = "E9jpcSet6rPy7Q2bPVLpg2bVytnp2MXz79kk6xv7vFZE";

const TE = new TextEncoder();
const WP_TICK_OFFSET = 81;
const POS_WHIRLPOOL_OFFSET = 8;
const POS_TICK_LOWER_OFFSET = 88;
const POS_TICK_UPPER_OFFSET = 92;
const MIN_GROSS_SOL_LAMPORTS = 100_000n;
const MIN_LOCK_LAMPORTS = 1_000n;
const MAX_TICK_UPPER = 443_520;

export interface SwigAutoSaveAppend {
  instructions: TransactionInstruction[];
  extraSigners: Keypair[];
  lockLamports: bigint;
  userLamports: bigint;
  rakeLamports: bigint;
  reusedPos: boolean;
  whirlpool: string;
}

class Writer {
  private b: number[] = [];
  u8(v: number) {
    if (!Number.isInteger(v) || v < 0 || v > 0xff) throw new RangeError(`u8 ${v}`);
    this.b.push(v);
  }
  u16(v: number) {
    if (!Number.isInteger(v) || v < 0 || v > 0xffff) throw new RangeError(`u16 ${v}`);
    this.b.push(v & 0xff, (v >>> 8) & 0xff);
  }
  i32(v: number) {
    const buf = new ArrayBuffer(4);
    new DataView(buf).setInt32(0, v, true);
    for (const x of new Uint8Array(buf)) this.b.push(x);
  }
  u64(v: bigint) {
    let x = v;
    for (let i = 0; i < 8; i++) {
      this.b.push(Number(x & 0xffn));
      x >>= 8n;
    }
  }
  bytes(arr: Uint8Array) {
    for (const x of arr) this.b.push(x);
  }
  out(): Uint8Array {
    return Uint8Array.from(this.b);
  }
}

function positionPda(posMint: string): string {
  return pdaAddress([TE.encode("position"), decodeBase58(posMint, 32)], ORCA_WHIRLPOOL_PROGRAM_ID);
}

function lockConfigPda(pos: string): string {
  return pdaAddress([TE.encode("lock_config"), decodeBase58(pos, 32)], ORCA_WHIRLPOOL_PROGRAM_ID);
}

function tickArrayPda(wp: string, startTick: number): string {
  return pdaAddress([TE.encode("tick_array"), decodeBase58(wp, 32), TE.encode(String(startTick))], ORCA_WHIRLPOOL_PROGRAM_ID);
}

function startOfTickArray(tick: number): number {
  const span = FLAGSHIP_WP_TICK_SPACING * 88;
  return Math.floor(tick / span) * span;
}

function ceilSpacing(tick: number): number {
  return Math.ceil(tick / FLAGSHIP_WP_TICK_SPACING) * FLAGSHIP_WP_TICK_SPACING;
}

async function findReusableWsolPos(
  conn: Connection,
  owner: string,
  tickCurrent: number,
): Promise<{ posMint: string; tickLower: number; tickUpper: number } | null> {
  try {
    const t22 = await conn.getParsedTokenAccountsByOwner(new PublicKey(owner), {
      programId: new PublicKey(TOKEN_2022_PROGRAM_ID),
    });
    const mints: string[] = [];
    for (const item of t22.value) {
      const info = (item.account.data.parsed as { info?: { mint?: string; tokenAmount?: { amount?: string; decimals?: number } } })?.info;
      if (info?.mint && info.tokenAmount?.amount === "1" && info.tokenAmount?.decimals === 0) {
        mints.push(info.mint);
      }
    }
    if (mints.length === 0) return null;
    const limited = mints.slice(0, 20);
    const posAddrs = limited.map((m) => positionPda(m));
    const infos = await conn.getMultipleAccountsInfo(posAddrs.map((a) => new PublicKey(a)), "confirmed");
    for (let i = 0; i < infos.length; i++) {
      const acc = infos[i];
      if (!acc || acc.owner.toBase58() !== ORCA_WHIRLPOOL_PROGRAM_ID || acc.data.length < 216) continue;
      const wp = encodeBase58(acc.data.subarray(POS_WHIRLPOOL_OFFSET, POS_WHIRLPOOL_OFFSET + 32));
      if (wp !== FLAGSHIP_WP_ADDRESS) continue;
      const tickLower = acc.data.readInt32LE(POS_TICK_LOWER_OFFSET);
      const tickUpper = acc.data.readInt32LE(POS_TICK_UPPER_OFFSET);
      if (tickLower > tickCurrent && tickUpper >= tickLower) {
        return { posMint: limited[i], tickLower, tickUpper };
      }
    }
  } catch {
    // ignore scan failure and open fresh position
  }
  return null;
}

/**
 * Inspect swap inner instructions to estimate gross WSOL spent by `swigWallet`
 * (looks for SystemProgram.transfer into the wallet's WSOL ATA).
 */
export function inferGrossWsolFromInnerIxs(
  innerIxs: TransactionInstruction[],
  swigWallet: string,
): bigint {
  const wsolAta = ataAddress(swigWallet, SOL_MINT, TOKEN_PROGRAM_ID);
  let total = 0n;
  for (const ix of innerIxs) {
    if (ix.programId.toBase58() !== SYSTEM_PROGRAM_ID) continue;
    if (ix.data.length < 12) continue;
    // SystemProgram.transfer discriminator = u32le(2)
    const disc = ix.data[0] | (ix.data[1] << 8) | (ix.data[2] << 16) | (ix.data[3] << 24);
    if (disc !== 2) continue;
    const from = ix.keys[0]?.pubkey.toBase58();
    const to = ix.keys[1]?.pubkey.toBase58();
    if (from === swigWallet && to === wsolAta) {
      let lamports = 0n;
      for (let i = 7; i >= 0; i--) lamports = (lamports << 8n) | BigInt(ix.data[4 + i]);
      total += lamports;
    }
  }
  return total;
}

export async function buildSwigAutoSaveAppendIxs(args: {
  rpcUrl: string;
  swigWallet: string;
  grossSolLamports: bigint;
  inBps: number;
}): Promise<SwigAutoSaveAppend | null> {
  const bps = Math.max(0, Math.min(255, Math.round(args.inBps)));
  if (bps <= 0 || args.grossSolLamports < MIN_GROSS_SOL_LAMPORTS) return null;
  const lockLamports = (args.grossSolLamports * BigInt(bps)) / 10_000n;
  if (lockLamports < MIN_LOCK_LAMPORTS) return null;
  const rakeLamports = lockLamports / 10n;
  const userLamports = lockLamports - rakeLamports;

  const conn = new Connection(args.rpcUrl, "confirmed");
  const wpInfo = await conn.getAccountInfo(new PublicKey(FLAGSHIP_WP_ADDRESS), "confirmed");
  if (!wpInfo || wpInfo.data.length < WP_TICK_OFFSET + 4) return null;
  const tickCurrent = wpInfo.data.readInt32LE(WP_TICK_OFFSET);

  const reusable = await findReusableWsolPos(conn, args.swigWallet, tickCurrent);
  const freshMint = reusable ? null : Keypair.generate();
  const posMint = reusable ? reusable.posMint : freshMint!.publicKey.toBase58();
  const reuseUserPos = Boolean(reusable);
  const tickLower = reusable ? reusable.tickLower : Math.max(ceilSpacing(tickCurrent + FLAGSHIP_WP_TICK_SPACING), -MAX_TICK_UPPER);
  const tickUpper = reusable ? reusable.tickUpper : MAX_TICK_UPPER;
  const startLo = startOfTickArray(tickLower);
  const startHi = startOfTickArray(tickUpper);

  const userAtaIn = ataAddress(args.swigWallet, SOL_MINT, TOKEN_PROGRAM_ID);
  const userAtaOut = ataAddress(args.swigWallet, USDC_MINT, TOKEN_PROGRAM_ID);
  const rakeAtaA = ataAddress(RAKE_VAULT_PDA, SOL_MINT, TOKEN_PROGRAM_ID);
  const rakeAtaB = ataAddress(RAKE_VAULT_PDA, USDC_MINT, TOKEN_PROGRAM_ID);
  const taLo = tickArrayPda(FLAGSHIP_WP_ADDRESS, startLo);
  const taHi = tickArrayPda(FLAGSHIP_WP_ADDRESS, startHi);
  const uPos = positionPda(posMint);
  const uPosAta = ataAddress(args.swigWallet, posMint, TOKEN_2022_PROGRAM_ID);
  const uLock = lockConfigPda(uPos);

  const metas: Array<{ pubkey: PublicKey; isWritable: boolean; isSigner: boolean }> = [];
  const idxMap = new Map<string, number>();
  const add = (address: string, isWritable: boolean, isSigner: boolean): number => {
    const existing = idxMap.get(address);
    if (existing !== undefined) {
      metas[existing].isWritable ||= isWritable;
      metas[existing].isSigner ||= isSigner;
      return existing;
    }
    const idx = metas.length;
    idxMap.set(address, idx);
    metas.push({ pubkey: new PublicKey(address), isWritable, isSigner });
    return idx;
  };

  add(args.swigWallet, true, true);
  const idxUserAtaIn = add(userAtaIn, true, false);
  const idxUserAtaOut = add(userAtaOut, true, false);

  const flags =
    FLAG_ADAPTIVE |
    FLAG_IN_IS_A |
    (reuseUserPos ? FLAG_REUSE_IN_USER_POS : 0) |
    FLAG_SKIP_POS_METADATA;

  const memoData = TE.encode("lping");
  const w = new Writer();
  w.u8(TAG_SWAP_LOCK_V2);
  w.u8(bps);
  w.u8(0); // outLockBps
  w.u8(flags);
  w.u64(args.grossSolLamports);
  w.u64(0n); // minOut
  w.u8(idxUserAtaIn);
  w.u8(idxUserAtaOut);
  w.u8(1); // step_count = 1 (Memo noop — keeps CPI depth at 4!)
  w.u8(add(MEMO_PROGRAM_ID, false, false));
  w.u8(0); // step accounts len
  w.u16(memoData.length);
  w.bytes(memoData);
  w.u8(0); // patch_count
  w.u8(0); // fee_flag

  // OrcaCommonV2 (17 bytes)
  w.u8(add(ORCA_WHIRLPOOL_PROGRAM_ID, false, false));
  w.u8(add(FLAGSHIP_WP_CONFIG, false, false));
  w.u8(add(FLAGSHIP_WP_ADDRESS, true, false));
  w.u8(add(SOL_MINT, false, false));
  w.u8(add(USDC_MINT, false, false));
  w.u8(add(FLAGSHIP_WP_VAULT_A, true, false));
  w.u8(add(FLAGSHIP_WP_VAULT_B, true, false));
  w.u8(add(TOKEN_PROGRAM_ID, false, false));
  w.u8(add(TOKEN_PROGRAM_ID, false, false));
  w.u8(add(TOKEN_2022_PROGRAM_ID, false, false));
  w.u8(add(MEMO_PROGRAM_ID, false, false));
  w.u8(add(ATA_PROGRAM_ID, false, false));
  w.u8(add(SYSTEM_PROGRAM_ID, false, false));
  w.u8(add(WP_NFT_UPDATE_AUTH_ID, false, false));
  w.u8(add(RAKE_VAULT_PDA, false, false));
  w.u8(add(rakeAtaA, true, false));
  w.u8(add(rakeAtaB, true, false));

  // LockLegV2 (26 bytes)
  w.i32(tickLower);
  w.i32(tickUpper);
  w.i32(startLo);
  w.i32(startHi);
  w.u8(add(taLo, true, false));
  w.u8(add(taHi, true, false));
  w.u8(add(posMint, !reuseUserPos, !reuseUserPos));
  w.u8(add(uPos, true, false));
  w.u8(add(uPosAta, !reuseUserPos, false));
  w.u8(add(uLock, !reuseUserPos, false));
  w.u8(add(RAKE_A_TA_LO, true, false));
  w.u8(add(RAKE_A_TA_HI, true, false));
  w.u8(add(RAKE_A_POS, true, false));
  w.u8(add(RAKE_A_POS_ATA, false, false));

  const swigWalletPk = new PublicKey(args.swigWallet);
  const wsolAtaPk = new PublicKey(userAtaIn);
  const usdcAtaPk = new PublicKey(userAtaOut);
  const ataProgPk = new PublicKey(ATA_PROGRAM_ID);
  const splPk = new PublicKey(TOKEN_PROGRAM_ID);

  const createWsolAtaIx = new TransactionInstruction({
    programId: ataProgPk,
    keys: [
      { pubkey: swigWalletPk, isSigner: true, isWritable: true },
      { pubkey: wsolAtaPk, isSigner: false, isWritable: true },
      { pubkey: swigWalletPk, isSigner: false, isWritable: false },
      { pubkey: new PublicKey(SOL_MINT), isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: splPk, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([1]), // createIdempotent
  });
  const createUsdcAtaIx = new TransactionInstruction({
    programId: ataProgPk,
    keys: [
      { pubkey: swigWalletPk, isSigner: true, isWritable: true },
      { pubkey: usdcAtaPk, isSigner: false, isWritable: true },
      { pubkey: swigWalletPk, isSigner: false, isWritable: false },
      { pubkey: new PublicKey(USDC_MINT), isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: splPk, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([1]),
  });
  const wrapSolIx = SystemProgram.transfer({
    fromPubkey: swigWalletPk,
    toPubkey: wsolAtaPk,
    lamports: Number(lockLamports),
  });
  const syncNativeIx = new TransactionInstruction({
    programId: splPk,
    keys: [{ pubkey: wsolAtaPk, isSigner: false, isWritable: true }],
    data: Buffer.from([17]), // syncNative
  });
  const lpZapIx = new TransactionInstruction({
    programId: new PublicKey(LP_ZAP_PROGRAM_ID),
    keys: metas,
    data: Buffer.from(w.out()),
  });

  return {
    instructions: [createWsolAtaIx, createUsdcAtaIx, wrapSolIx, syncNativeIx, lpZapIx],
    extraSigners: freshMint ? [freshMint] : [],
    lockLamports,
    userLamports,
    rakeLamports,
    reusedPos: reuseUserPos,
    whirlpool: FLAGSHIP_WP_ADDRESS,
  };
}
