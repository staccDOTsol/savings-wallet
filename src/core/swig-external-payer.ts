import { PublicKey, TransactionInstruction } from "@solana/web3.js";
import { ATA_PROGRAM_ID } from "./codec.ts";

/**
 * A fee sponsor is not a position signer. Replace only a sole external
 * signer that is the original message payer, with no authorizing references
 * except the funding account of canonical ATA creation. No arbitrary
 * signer removal, market-maker signature fabrication, or token rerouting.
 */
export function replaceFeeOnlySponsor(args: {
  inner: TransactionInstruction[];
  externalSigners: string[];
  originalPayer: string;
  replacementPayer: string;
  origin?: string;
}): { instructions: TransactionInstruction[]; replacedAtaPayers: number } | null {
  if (!["https://jup.ag", "https://www.jup.ag"].includes(args.origin ?? "") ||
      args.externalSigners.length !== 1 || args.externalSigners[0] !== args.originalPayer) return null;
  let replacedAtaPayers = 0;
  const next: TransactionInstruction[] = [];
  for (const ix of args.inner) {
    if (ix.programId.toBase58() === args.originalPayer) return null;
    const indices = ix.keys.flatMap((k, i) => k.pubkey.toBase58() === args.originalPayer ? [i] : []);
    if (indices.length === 0) { next.push(ix); continue; }
    // ATA Create / CreateIdempotent uses only key 0 as its funding signer.
    if (ix.programId.toBase58() !== ATA_PROGRAM_ID || indices.length !== 1 || indices[0] !== 0 ||
        !ix.keys[0].isSigner || !ix.keys[0].isWritable ||
        !(ix.data.length === 0 || ix.data.length === 1 && (ix.data[0] === 0 || ix.data[0] === 1))) return null;
    const keys = ix.keys.map((k,i) => i===0 ? {...k,pubkey:new PublicKey(args.replacementPayer)} : k);
    next.push(new TransactionInstruction({programId:ix.programId,keys,data:ix.data}));
    replacedAtaPayers++;
  }
  return {instructions:next,replacedAtaPayers};
}
