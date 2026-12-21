// Permissionless Coral xNFT Install + Review + Reputation module.
// Targets live mainnet Coral xNFT program: xnft5aaToUM4UFETUQfj7NUDUBdvYHTVhNFThEYTm55 (GPL-3.0).
// Exact Anchor discriminators & PDA seeds verified against programs/xnft/src/instructions/{create_install,create_review,delete_review}.rs.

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
  encodeBase58,
  findProgramAddress,
  sha256,
} from "./codec.ts";

export const XNFT_PROGRAM_ID = "xnft5aaToUM4UFETUQfj7NUDUBdvYHTVhNFThEYTm55";
export const XNFT_MIN_RATING = 1;
export const XNFT_MAX_RATING = 5;
export const XNFT_MAX_REVIEW_URI_LEN = 256;

const TE = new TextEncoder();

export interface OnchainXnftRecord {
  address: string;
  name: string;
  publisher: string;
  installVault: string;
  masterMetadata: string;
  masterMint: string;
  installAuthority: string | null;
  curator: { pubkey: string; verified: boolean } | null;
  uri: string;
  kind: "app" | "collectible";
  tag: string;
  supply: number | null;
  totalInstalls: number;
  installPriceLamports: string;
  createdTs: number;
  updatedTs: number;
  totalRating: number;
  numRatings: number;
  avgRating: number;
  suspended: boolean;
}

export interface OnchainReviewRecord {
  address: string;
  author: string;
  xnft: string;
  rating: number;
  uri: string;
}

export interface OnchainXnftsIndex {
  programId: string;
  policy: string;
  updatedAt: string;
  totalCount: number;
  appsCount: number;
  collectiblesCount: number;
  reviewsCount: number;
  xnfts: OnchainXnftRecord[];
  reviewsSample: OnchainReviewRecord[];
}

function anchorDisc(name: string): Uint8Array {
  return sha256(TE.encode(`global:${name}`)).subarray(0, 8);
}

function encodeBorshString(s: string): Uint8Array {
  const bytes = TE.encode(s);
  const out = new Uint8Array(4 + bytes.length);
  out[0] = bytes.length & 0xff;
  out[1] = (bytes.length >>> 8) & 0xff;
  out[2] = (bytes.length >>> 16) & 0xff;
  out[3] = (bytes.length >>> 24) & 0xff;
  out.set(bytes, 4);
  return out;
}

export function deriveInstallPda(author: string, xnft: string): string {
  const [pda] = findProgramAddress(
    [TE.encode("install"), new PublicKey(author).toBytes(), new PublicKey(xnft).toBytes()],
    new PublicKey(XNFT_PROGRAM_ID).toBytes(),
  );
  return encodeBase58(pda);
}

export function deriveReviewPda(xnft: string, author: string): string {
  const [pda] = findProgramAddress(
    [TE.encode("review"), new PublicKey(xnft).toBytes(), new PublicKey(author).toBytes()],
    new PublicKey(XNFT_PROGRAM_ID).toBytes(),
  );
  return encodeBase58(pda);
}

export function validateReviewInput(rating: number, uri: string): { rating: number; uri: string } {
  if (!Number.isInteger(rating) || rating < XNFT_MIN_RATING || rating > XNFT_MAX_RATING) {
    throw new Error(`Rating must be an integer between ${XNFT_MIN_RATING} and ${XNFT_MAX_RATING}`);
  }
  const cleanUri = String(uri ?? "").trim();
  if (cleanUri.length > XNFT_MAX_REVIEW_URI_LEN) {
    throw new Error(`Review URI exceeds ${XNFT_MAX_REVIEW_URI_LEN} characters`);
  }
  if (cleanUri.length > 0) {
    let parsed: URL;
    try {
      parsed = new URL(cleanUri);
    } catch {
      throw new Error("Review comment URI must be empty or a valid https:// URL");
    }
    if (parsed.protocol !== "https:") {
      throw new Error("Review comment URI must use https:// (unsafe scheme blocked)");
    }
  }
  return { rating, uri: cleanUri };
}

/**
 * Bayesian-weighted reputation score (0..100):
 * Shrinks low-sample averages toward a 3.2 prior (m=5) + bounded log-install signal
 * so a single 5★ review cannot outrank established, battle-tested xNFTs.
 */
export function computeReputationScore(
  avgRating: number,
  numRatings: number,
  totalInstalls: number,
  suspended = false,
): number {
  if (suspended) return 0;
  const n = Math.max(0, Number.isFinite(numRatings) ? numRatings : 0);
  const avg = Math.max(0, Math.min(5, Number.isFinite(avgRating) ? avgRating : 0));
  const installs = Math.max(0, Number.isFinite(totalInstalls) ? totalInstalls : 0);
  const PRIOR_M = 5;
  const PRIOR_C = 3.2;
  const bayes = n > 0 ? (n * avg + PRIOR_M * PRIOR_C) / (n + PRIOR_M) : 0;
  const ratingComponent = n > 0 ? (bayes / 5) * 80 : 0;
  const installComponent = installs > 0 ? Math.min(20, Math.log10(installs + 1) * 5) : 0;
  return Math.round((ratingComponent + installComponent) * 10) / 10;
}

export function buildCreateInstallIx(params: {
  xnft: string;
  installVault: string;
  target: string;
  authority?: string;
}): TransactionInstruction {
  const authority = params.authority ?? params.target;
  const installPda = deriveInstallPda(params.target, params.xnft);
  const disc = anchorDisc("create_install");
  return new TransactionInstruction({
    programId: new PublicKey(XNFT_PROGRAM_ID),
    keys: [
      { pubkey: new PublicKey(params.xnft), isSigner: false, isWritable: true },
      { pubkey: new PublicKey(params.installVault), isSigner: false, isWritable: true },
      { pubkey: new PublicKey(installPda), isSigner: false, isWritable: true },
      { pubkey: new PublicKey(params.target), isSigner: true, isWritable: true },
      { pubkey: new PublicKey(authority), isSigner: true, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.from(disc),
  });
}

export function buildCreateReviewIx(params: {
  install: string;
  masterToken: string;
  xnft: string;
  author: string;
  uri: string;
  rating: number;
}): TransactionInstruction {
  const clean = validateReviewInput(params.rating, params.uri);
  const reviewPda = deriveReviewPda(params.xnft, params.author);
  const disc = anchorDisc("create_review");
  const uriBytes = encodeBorshString(clean.uri);
  const data = new Uint8Array(disc.length + uriBytes.length + 1);
  data.set(disc, 0);
  data.set(uriBytes, disc.length);
  data[disc.length + uriBytes.length] = clean.rating;

  return new TransactionInstruction({
    programId: new PublicKey(XNFT_PROGRAM_ID),
    keys: [
      { pubkey: new PublicKey(params.install), isSigner: false, isWritable: false },
      { pubkey: new PublicKey(params.masterToken), isSigner: false, isWritable: false },
      { pubkey: new PublicKey(params.xnft), isSigner: false, isWritable: true },
      { pubkey: new PublicKey(reviewPda), isSigner: false, isWritable: true },
      { pubkey: new PublicKey(params.author), isSigner: true, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.from(data),
  });
}

export function buildDeleteReviewIx(params: {
  xnft: string;
  author: string;
  receiver?: string;
}): TransactionInstruction {
  const reviewPda = deriveReviewPda(params.xnft, params.author);
  const receiver = params.receiver ?? params.author;
  const disc = anchorDisc("delete_review");
  return new TransactionInstruction({
    programId: new PublicKey(XNFT_PROGRAM_ID),
    keys: [
      { pubkey: new PublicKey(reviewPda), isSigner: false, isWritable: true },
      { pubkey: new PublicKey(params.xnft), isSigner: false, isWritable: true },
      { pubkey: new PublicKey(receiver), isSigner: false, isWritable: true },
      { pubkey: new PublicKey(params.author), isSigner: true, isWritable: false },
    ],
    data: Buffer.from(disc),
  });
}

async function rpcJson<T>(rpcUrl: string, method: string, params: unknown[]): Promise<T> {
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

const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const ASSOCIATED_TOKEN_PROGRAM_ID = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";

function deriveAta(owner: string, mint: string): string {
  const [ata] = findProgramAddress(
    [
      new PublicKey(owner).toBytes(),
      new PublicKey(TOKEN_PROGRAM_ID).toBytes(),
      new PublicKey(mint).toBytes(),
    ],
    new PublicKey(ASSOCIATED_TOKEN_PROGRAM_ID).toBytes(),
  );
  return encodeBase58(ata);
}

async function resolveMasterTokenHolder(
  masterMint: string,
  publisher: string,
  rpcUrl: string,
): Promise<{ address: string; owner?: string }> {
  // Fast path: check publisher's ATA directly via getAccountInfo (supported everywhere, zero index rate limits)
  const pubAta = deriveAta(publisher, masterMint);
  try {
    const info = await rpcJson<{
      value?: { data?: { parsed?: { info?: { owner?: string; tokenAmount?: { amount?: string } } } } } | null;
    }>(rpcUrl, "getAccountInfo", [pubAta, { encoding: "jsonParsed", commitment: "confirmed" }]);
    const parsed = info?.value?.data?.parsed?.info;
    if (parsed?.tokenAmount?.amount === "1") {
      return { address: pubAta, owner: parsed.owner };
    }
  } catch {
    // fall through to getTokenLargestAccounts
  }
  const largestRes = await rpcJson<{ value?: Array<{ address: string; amount: string }> }>(
    rpcUrl,
    "getTokenLargestAccounts",
    [masterMint],
  );
  const masterHolder = largestRes?.value?.find((x) => x.amount === "1")?.address;
  if (!masterHolder) {
    throw new Error("Could not locate master NFT token account on-chain.");
  }
  const holderInfo = await rpcJson<{
    value?: { data?: { parsed?: { info?: { owner?: string } } } } | null;
  }>(rpcUrl, "getAccountInfo", [masterHolder, { encoding: "jsonParsed", commitment: "confirmed" }]);
  return { address: masterHolder, owner: holderInfo?.value?.data?.parsed?.info?.owner };
}

export async function buildSubmitReviewTx(params: {
  xnft: OnchainXnftRecord;
  author: string;
  rating: number;
  uri?: string;
  rpcUrl?: string;
}): Promise<{
  wireBytes: Uint8Array;
  byteLength: number;
  reviewPda: string;
  installPda: string;
  needsInstall: boolean;
}> {
  const rpcUrl = params.rpcUrl ?? DEFAULT_RPC_URL;
  const clean = validateReviewInput(params.rating, params.uri ?? "");

  if (params.xnft.kind !== "app") {
    throw new Error("Only App xNFTs (not Collectibles) accept on-chain reviews.");
  }
  if (params.xnft.publisher === params.author) {
    throw new Error("Cannot review your own published xNFT (enforced on-chain).");
  }

  const installPda = deriveInstallPda(params.author, params.xnft.address);
  const reviewPda = deriveReviewPda(params.xnft.address, params.author);

  const [masterInfo, acctsRes, bhRes] = await Promise.all([
    resolveMasterTokenHolder(params.xnft.masterMint, params.xnft.publisher, rpcUrl),
    rpcJson<{ value?: Array<{ owner: string } | null> }>(
      rpcUrl,
      "getMultipleAccounts",
      [[installPda, reviewPda], { encoding: "base64", commitment: "confirmed" }],
    ),
    rpcJson<{ value?: { blockhash?: string } }>(rpcUrl, "getLatestBlockhash", [{ commitment: "confirmed" }]),
  ]);

  const masterHolder = masterInfo.address;
  const masterOwner = masterInfo.owner;
  if (masterOwner && masterOwner === params.author) {
    throw new Error("Master token owner cannot self-review this xNFT.");
  }

  const installExists = Boolean(acctsRes?.value?.[0]);
  const reviewExists = Boolean(acctsRes?.value?.[1]);
  if (reviewExists) {
    throw new Error("You already posted an on-chain review for this xNFT (delete first to update).");
  }

  const blockhash = bhRes?.value?.blockhash;
  if (!blockhash) throw new Error("Failed to fetch recent blockhash");

  const instructions: TransactionInstruction[] = [];
  if (!installExists) {
    if (params.xnft.installAuthority) {
      throw new Error("This xNFT requires publisher install_authority to install before reviewing.");
    }
    if (params.xnft.suspended) {
      throw new Error("This xNFT is suspended on-chain and cannot accept new installs.");
    }
    instructions.push(
      buildCreateInstallIx({
        xnft: params.xnft.address,
        installVault: params.xnft.installVault,
        target: params.author,
      }),
    );
  }
  instructions.push(
    buildCreateReviewIx({
      install: installPda,
      masterToken: masterHolder,
      xnft: params.xnft.address,
      author: params.author,
      uri: clean.uri,
      rating: clean.rating,
    }),
  );

  const msg = new TransactionMessage({
    payerKey: new PublicKey(params.author),
    recentBlockhash: blockhash,
    instructions,
  }).compileToV0Message();
  const wireBytes = new VersionedTransaction(msg).serialize();

  return {
    wireBytes,
    byteLength: wireBytes.length,
    reviewPda,
    installPda,
    needsInstall: !installExists,
  };
}
