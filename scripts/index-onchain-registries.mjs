#!/usr/bin/env node
// Permissionless on-chain indexer for:
//   1. ALL live mainnet xNFTs + Reviews on xnft5aaToUM4UFETUQfj7NUDUBdvYHTVhNFThEYTm55 (ZERO gate, auto-included!)
//   2. Live Ouija Solana <-> Tor v3 .onion directory (replacing dead 402 ouija.social/directory)
//
// Outputs:
//   public/xnfts/onchain-xnfts.json
//   public/ouija/directory.json

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { PublicKey } from "@solana/web3.js";
import { solanaToOnion, resolveDomainToOnion } from "../src/core/ouija.ts";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const XNFT_PROGRAM_ID = "xnft5aaToUM4UFETUQfj7NUDUBdvYHTVhNFThEYTm55";
const OUIJA_GROUP_PROGRAM_ID = "EsrqfUpGRmYppZJ6spQtQJ2QzdSCQHYhvYXXHgpBRqhG";
const RPCS = [
  process.env.RPC_URL,
  "https://api.mainnet-beta.solana.com",
  "https://api.mainnet.solana.com",
  "https://solana-rpc.publicnode.com",
].filter(Boolean);

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function encodeBase58(bytes) {
  let num = 0n;
  for (const b of bytes) num = (num << 8n) + BigInt(b);
  let out = "";
  while (num > 0n) {
    out = B58[Number(num % 58n)] + out;
    num /= 58n;
  }
  for (const b of bytes) {
    if (b === 0) out = "1" + out;
    else break;
  }
  return out || "1";
}

function accountDiscB58(name) {
  return encodeBase58(crypto.createHash("sha256").update(`account:${name}`).digest().subarray(0, 8));
}

async function rpcJson(method, params) {
  let lastErr;
  for (const url of RPCS) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        signal: AbortSignal.timeout(25_000),
      });
      if (!res.ok) {
        lastErr = new Error(`${url} HTTP ${res.status}`);
        continue;
      }
      const j = await res.json();
      if (j.error) {
        lastErr = new Error(`${url} RPC ${JSON.stringify(j.error)}`);
        continue;
      }
      return { result: j.result, rpcUrl: url };
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error(`All RPCs failed for ${method}`);
}

const KINDS = ["app", "collectible"];
const TAGS = ["none", "defi", "game", "nfts"];

function parseXnftAccount(pubkey, buf) {
  try {
    let o = 8; // discriminator
    const readPk = () => {
      if (o + 32 > buf.length) throw new Error("oob pk");
      const pk = new PublicKey(buf.subarray(o, o + 32)).toBase58();
      o += 32;
      return pk;
    };
    const readOptPk = () => {
      const flag = buf[o++];
      if (flag === 0) return null;
      return readPk();
    };
    const readStr = () => {
      if (o + 4 > buf.length) throw new Error("oob str len");
      const len = buf.readUInt32LE(o);
      o += 4;
      if (len > 2048 || o + len > buf.length) throw new Error("oob str");
      const s = buf.subarray(o, o + len).toString("utf8").replace(/\0+$/g, "").trim();
      o += len;
      return s;
    };
    const publisher = readPk();
    const installVault = readPk();
    const masterMetadata = readPk();
    const masterMint = readPk();
    const installAuthority = readOptPk();
    let curator = null;
    const hasCurator = buf[o++];
    if (hasCurator === 1) {
      curator = { pubkey: readPk(), verified: buf[o++] === 1 };
    }
    const uri = readStr();
    const hasSeed = buf[o++];
    const mintSeedName = hasSeed === 1 ? readStr() : null;
    const kind = KINDS[buf[o++]] ?? "unknown";
    const tag = TAGS[buf[o++]] ?? "none";
    const hasSupply = buf[o++];
    const supply = hasSupply === 1 ? buf.readBigUInt64LE(o).toString() : null;
    if (hasSupply === 1) o += 8;
    const totalInstalls = Number(buf.readBigUInt64LE(o)); o += 8;
    const installPriceLamports = buf.readBigUInt64LE(o).toString(); o += 8;
    const createdTs = Number(buf.readBigInt64LE(o)); o += 8;
    const updatedTs = Number(buf.readBigInt64LE(o)); o += 8;
    const totalRating = Number(buf.readBigUInt64LE(o)); o += 8;
    const numRatings = buf.readUInt32LE(o); o += 4;
    const suspended = buf[o++] === 1;
    const avgRating = numRatings > 0 ? Number((totalRating / numRatings).toFixed(2)) : null;

    return {
      address: pubkey,
      name: mintSeedName || `xNFT ${masterMint.slice(0, 4)}…${masterMint.slice(-4)}`,
      publisher,
      installVault,
      masterMetadata,
      masterMint,
      installAuthority,
      curator,
      uri,
      kind,
      tag,
      supply,
      totalInstalls,
      installPriceLamports,
      createdTs,
      updatedTs,
      totalRating,
      numRatings,
      avgRating,
      suspended,
    };
  } catch {
    return null;
  }
}

function parseReviewAccount(pubkey, buf) {
  try {
    let o = 8;
    const author = new PublicKey(buf.subarray(o, o + 32)).toBase58(); o += 32;
    const xnft = new PublicKey(buf.subarray(o, o + 32)).toBase58(); o += 32;
    const rating = buf[o++];
    const uriLen = buf.readUInt32LE(o); o += 4;
    const uri = uriLen <= 512 && o + uriLen <= buf.length
      ? buf.subarray(o, o + uriLen).toString("utf8").replace(/\0+$/g, "").trim()
      : "";
    return { address: pubkey, author, xnft, rating, uri };
  } catch {
    return null;
  }
}

const KNOWN_OUIJA_ENTITIES = [
  { label: "331n (House 10% + Rake Vault)", category: "wallet", address: "331nEBz4i3XjyaUHVyHnpw9xBoW7D6P1qMPnUPd76Mth" },
  { label: "house2 (10% Split)", category: "wallet", address: "85fJJ6t5Kn5RqsypkLU48h7PNSYUzt8HkASkamLXFCSH" },
  { label: "house3 (10% Split)", category: "wallet", address: "B2iZNUnLjHrtDU7ayVcJMvd7AumvWDdR5PZBanjnn98S" },
  { label: "12Nq Orca Authority", category: "authority", address: "12Nqk2jyA3XNe3rPxAaLFixytmohnMrBfCsdwrCfWNm2" },
  { label: "lp-zap (ETZVHjJs)", category: "program", address: "ETZVHjJsKTN6xdByfuEmaNmxmYDzpp8LmiTzpNqX4AnQ" },
  { label: "Swig Smart Wallet", category: "program", address: "swigypWHEksbC64pWKwah1WTeh9JXwx8H1rJHLdbQMB" },
  { label: "Squads Smart Account", category: "program", address: "SMRTzfY6DfH5ik3TKiyLFfXexV8uSG3d2UksSCYdunG" },
  { label: "xNFT Protocol (Coral)", category: "program", address: "xnft5aaToUM4UFETUQfj7NUDUBdvYHTVhNFThEYTm55" },
  { label: "ouija-group (Mainnet)", category: "program", address: OUIJA_GROUP_PROGRAM_ID },
  { label: "toroSOL Program", category: "program", address: "62sN5ruWpmEssLxmfwgvEPpsE9oAcUAhJgtWeDdNahHP" },
  { label: "toroSOL Mint (T22)", category: "mint", address: "Gmd2K22WVRjhMH7eFfAWNa2y782zKSgHcgd8Gd457Mzt" },
  { label: "$WIRE Mint (T22)", category: "mint", address: "CafNJDCEJ1cBZzAt6gboYezTmW6RLE4bJr6NrVWopump" },
  { label: "Holosol Program", category: "program", address: "HKiSnPXaozmjKS3LavS4ic6w5JghC15gQKX7RYAwC24V" },
  { label: "Holosol Treasury", category: "treasury", address: "EimgziyPcdpPeQArPdAf1FBLh8G4Mtw8payWdEaXn7cv" },
  { label: "StarsWar Program", category: "program", address: "Hbu4EByGc17GxHYyiazxDMvtL6VvKxV4aRsZW95uzfu7" },
  { label: "Kash Dash Program", category: "program", address: "7LHp1cBFPnEMvyLHbbQ9qsXtDby8JdTv1QFrYkcNDPeN" },
  { label: "AllDomains TLD House", category: "program", address: "TLDHkysf5pCnKsVA4gXpNvmy7psXLPEu4LAdDJthT9S" },
  { label: "AllDomains ANS", category: "program", address: "ALTNSZ46uaAUU7XUV6awvdorLGqAsPwa9shm7h4uP2FK" },
  { label: "SNS (.sol) Program", category: "program", address: "58PwtjSDuFHuUkYjH9BYnnQKHfwo9reZhC2zMJv9JPkx" },
  { label: ".stacc TLD House PDA", category: "tld", address: "738c185137h23fBnyMXK5cKz1qgvcjCuB2pvxPkRdCXZ" },
];

const FEATURED_DOMAINS = ["stacc.stacc", "sol.stacc", "toly.sol"];

async function main() {
  const updatedAt = new Date().toISOString();

  // 1. Auto-index ALL live mainnet xNFTs + Reviews (ZERO gate!)
  const { result: xnftAccts, rpcUrl } = await rpcJson("getProgramAccounts", [
    XNFT_PROGRAM_ID,
    { encoding: "base64", filters: [{ memcmp: { offset: 0, bytes: accountDiscB58("Xnft") } }] },
  ]);
  const { result: revAccts } = await rpcJson("getProgramAccounts", [
    XNFT_PROGRAM_ID,
    { encoding: "base64", filters: [{ memcmp: { offset: 0, bytes: accountDiscB58("Review") } }] },
  ]);

  const parsedXnfts = (xnftAccts || [])
    .map((a) => parseXnftAccount(a.pubkey, Buffer.from(a.account.data[0], "base64")))
    .filter(Boolean)
    .sort((a, b) => {
      if ((b.numRatings > 0) !== (a.numRatings > 0)) return b.numRatings > 0 ? 1 : -1;
      if ((b.avgRating ?? 0) !== (a.avgRating ?? 0)) return (b.avgRating ?? 0) - (a.avgRating ?? 0);
      return b.totalInstalls - a.totalInstalls;
    });

  const parsedReviews = (revAccts || [])
    .map((a) => parseReviewAccount(a.pubkey, Buffer.from(a.account.data[0], "base64")))
    .filter(Boolean);

  const onchainOut = {
    programId: XNFT_PROGRAM_ID,
    policy: "permissionless-zero-gate-reviews-govern",
    updatedAt,
    rpcUrl,
    totalCount: parsedXnfts.length,
    appsCount: parsedXnfts.filter((x) => x.kind === "app").length,
    collectiblesCount: parsedXnfts.filter((x) => x.kind === "collectible").length,
    reviewsCount: parsedReviews.length,
    xnfts: parsedXnfts,
    reviewsSample: parsedReviews.slice(0, 50),
  };

  fs.mkdirSync(path.join(ROOT, "public", "xnfts"), { recursive: true });
  fs.writeFileSync(path.join(ROOT, "public", "xnfts", "onchain-xnfts.json"), JSON.stringify(onchainOut, null, 2) + "\n");

  // 2. Build live Ouija Solana <-> Tor v3 .onion directory
  const resolvedDomains = [];
  for (const dom of FEATURED_DOMAINS) {
    try {
      const r = await resolveDomainToOnion(dom, "https://api.mainnet-beta.solana.com");
      resolvedDomains.push({
        label: r.domain,
        category: "domain",
        source: r.source,
        address: r.owner,
        onion: r.onion,
      });
    } catch (e) {
      resolvedDomains.push({
        label: dom,
        category: "domain",
        source: "unresolved",
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }

  // Count live ouija-group accounts on mainnet
  let ouijaGroupsCount = 0;
  try {
    const { result: og } = await rpcJson("getProgramAccounts", [
      OUIJA_GROUP_PROGRAM_ID,
      { encoding: "base64", dataSlice: { offset: 0, length: 0 } },
    ]);
    ouijaGroupsCount = (og || []).length;
  } catch {
    // ignore
  }

  const directoryOut = {
    name: "Ouija Solana ↔ Tor v3 .onion Directory",
    defaultTld: "stacc",
    ouijaGroupProgramId: OUIJA_GROUP_PROGRAM_ID,
    ouijaGroupAccountsLive: ouijaGroupsCount,
    updatedAt,
    entries: [
      ...resolvedDomains.filter((d) => d.onion),
      ...KNOWN_OUIJA_ENTITIES.map((e) => ({
        ...e,
        source: "ecosystem",
        onion: solanaToOnion(e.address),
      })),
    ],
    unresolvedDomains: resolvedDomains.filter((d) => !d.onion),
  };

  fs.mkdirSync(path.join(ROOT, "public", "ouija"), { recursive: true });
  fs.writeFileSync(path.join(ROOT, "public", "ouija", "directory.json"), JSON.stringify(directoryOut, null, 2) + "\n");

  console.log(JSON.stringify({
    ok: true,
    onchainXnfts: onchainOut.totalCount,
    apps: onchainOut.appsCount,
    collectibles: onchainOut.collectiblesCount,
    reviews: onchainOut.reviewsCount,
    ouijaEntries: directoryOut.entries.length,
    ouijaGroupAccountsLive: ouijaGroupsCount,
  }, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
