import test from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { compileUnsignedTransactionV1, parseTransactionV1 } from "./txv1.ts";
import { decodeTxSummary, signWireTransaction, verifyEd25519Bytes } from "./tx-engine.ts";
import { checkAdditionalPayer, estimatedSwigFee, verifySwigFeePayer } from "./swig-fee-payer.ts";
import { SWIG_PROGRAM_ID } from "./codec.ts";

const authority = Keypair.generate();
const payer = Keypair.generate();
const swigWallet = Keypair.generate().publicKey;
const blockhash = "11111111111111111111111111111111";
const p = payer.publicKey.toBase58();
const a = authority.publicKey.toBase58();
const ix = new TransactionInstruction({
  programId: new PublicKey(SWIG_PROGRAM_ID),
  keys: [{pubkey: authority.publicKey, isSigner: true, isWritable: false},
    {pubkey: swigWallet, isSigner: false, isWritable: true}],
  data: Buffer.from([1]),
});
function v1(priorityFeeLamports=0n) {
  return compileUnsignedTransactionV1(p, blockhash, [{
    programId: ix.programId.toBase58(),
    keys: ix.keys.map(k=>({address:k.pubkey.toBase58(),isSigner:k.isSigner,isWritable:k.isWritable})),
    data: ix.data,
  }], {priorityFeeLamports}).wireBytes;
}
test("V1 explicit payer and authority are distinct signer slots and both signatures verify", async () => {
  const wire = v1(500n);
  const d = decodeTxSummary(wire);
  assert.equal(d.feePayer,p);
  assert.equal(estimatedSwigFee(d),10_500n);
  verifySwigFeePayer(d,a,p,{ok:true,payerDeltaLamports:-10_500n});
  const signed = await signWireTransaction(await signWireTransaction(wire,authority),payer);
  const q = parseTransactionV1(signed);
  for (const key of [p,a]) assert.equal(await verifyEd25519Bytes(key,q.messageBytes,q.signatures[q.signerPubkeys.indexOf(key)]),true);
});
test("v0 distinct payer and authority signatures; fee-only guard", async () => {
  const wire = new VersionedTransaction(new TransactionMessage({payerKey:payer.publicKey,recentBlockhash:blockhash,instructions:[ix]}).compileToV0Message()).serialize();
  const d=decodeTxSummary(wire);
  assert.equal(d.feePayer,p); verifySwigFeePayer(d,a,p,{ok:true,payerDeltaLamports:-10_000n});
  const signed = VersionedTransaction.deserialize(await signWireTransaction(await signWireTransaction(wire,authority),payer));
  for (const key of [a,p]) {const i=signed.message.staticAccountKeys.findIndex(k=>k.toBase58()===key); assert.equal(await verifyEd25519Bytes(key,signed.message.serialize(),signed.signatures[i]),true);}
});
test("reject wrong payer, removed authority, unknown simulated debit and fee cap", () => {
  const d=decodeTxSummary(v1());
  assert.throws(()=>verifySwigFeePayer({...d,feePayer:a},a,p,{ok:true,payerDeltaLamports:-10000n}));
  assert.throws(()=>verifySwigFeePayer({...d,signerPubkeys:[p]},a,p,{ok:true,payerDeltaLamports:-10000n}));
  assert.throws(()=>verifySwigFeePayer(d,a,p,{ok:true,payerDeltaLamports:null}));
  assert.throws(()=>verifySwigFeePayer(d,a,p,{ok:true,payerDeltaLamports:-10001n}));
  assert.throws(()=>verifySwigFeePayer(decodeTxSummary(v1(1_000_000n)),a,p,{ok:true,payerDeltaLamports:-1010000n}));
  assert.throws(()=>checkAdditionalPayer(d,a,p));
  assert.doesNotThrow(()=>checkAdditionalPayer({...d,staticAddresses:[a]},a,p));
});
