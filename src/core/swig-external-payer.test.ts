import test from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey, TransactionInstruction } from "@solana/web3.js";
import { ATA_PROGRAM_ID, SYSTEM_PROGRAM_ID } from "./codec.ts";
import { replaceFeeOnlySponsor } from "./swig-external-payer.ts";
const k=()=>Keypair.generate().publicKey;
const sponsor=k(), replacement=k(), owner=k(), ata=k(), mint=k();
const originalPayer=sponsor.toBase58(), replacementPayer=replacement.toBase58(), externalSigners=[originalPayer], origin="https://jup.ag";
const ix=(program:string,keys:TransactionInstruction["keys"],data:Uint8Array=Uint8Array.of(1))=>new TransactionInstruction({programId:new PublicKey(program),keys,data:Buffer.from(data)});
const s={pubkey:sponsor,isSigner:true,isWritable:true};
const own={pubkey:owner,isSigner:true,isWritable:false};
function apply(inner:TransactionInstruction[],extra={}){return replaceFeeOnlySponsor({inner,externalSigners,originalPayer,replacementPayer,origin,...extra});}
test("fee-only external payer can be replaced on Jupiter with identical inner instructions",()=>{
 const a=ix(SYSTEM_PROGRAM_ID,[own]);const result=apply([a]);assert.ok(result);assert.equal(result.instructions[0],a);assert.equal(result.replacedAtaPayers,0);
});
test("canonical ATA funding role can be replaced, owner/mint and bytes unchanged",()=>{
 const a=ix(ATA_PROGRAM_ID,[s,{pubkey:ata,isSigner:false,isWritable:true},own,{pubkey:mint,isSigner:false,isWritable:false}]);const result=apply([a]);assert.ok(result);assert.equal(result.replacedAtaPayers,1);assert.ok(result.instructions[0].keys[0].pubkey.equals(replacement));assert.deepEqual(result.instructions[0].keys.slice(1),a.keys.slice(1));assert.deepEqual(result.instructions[0].data,a.data);
});
test("reject real market-maker signer, source money movement, sponsor recipient, noncanonical ATA, other origins",()=>{
 assert.equal(apply([ix(SYSTEM_PROGRAM_ID,[s,own])]),null);assert.equal(apply([ix(ATA_PROGRAM_ID,[own,s])]),null);assert.equal(apply([ix(ATA_PROGRAM_ID,[s,own],Uint8Array.of(2))]),null);
 assert.equal(apply([],{externalSigners:[owner.toBase58()]}),null);assert.equal(apply([],{externalSigners:[originalPayer,owner.toBase58()]}),null);assert.equal(apply([],{origin:"https://not-jup.ag"}),null);
});
