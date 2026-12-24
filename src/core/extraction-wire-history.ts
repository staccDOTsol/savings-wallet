import {VersionedTransaction} from "@solana/web3.js";
import {decodeBase64,decodeBase58,encodeBase58,isValidPubkey,SYSTEM_PROGRAM_ID} from "./codec.ts";
import {parseTransactionV1,V1_VERSION_PREFIX} from "./txv1.ts";
import type {HistoryTx,ParsedIx} from "./history-analysis.ts";
const obj=(x:unknown):x is Record<string,any>=>!!x&&typeof x==="object"&&!Array.isArray(x);
const saneInt=(n:unknown)=>Number.isSafeInteger(n)&&Number(n)>=0;
// The E8 archive may return a wire-only/fee-only record. It is not enough for
// fee extraction or P&L. Require the actual complete balance, inner/log metadata.
export function hasCompleteWireMeta(m:unknown):boolean {
 return obj(m)&&Object.hasOwn(m,"err")&&saneInt(m.fee)&&Array.isArray(m.preBalances)&&Array.isArray(m.postBalances)
  &&Array.isArray(m.preTokenBalances)&&Array.isArray(m.postTokenBalances)
  &&(Array.isArray(m.innerInstructions)||m.innerInstructions===null)
  &&(Array.isArray(m.logMessages)||m.logMessages===null);
}
function systemTransfer(program:string,keys:string[],data:Uint8Array):ParsedIx["parsed"]|undefined {
 if(program!==SYSTEM_PROGRAM_ID||keys.length<2||data.length!==12||data[0]!==2||data[1]!==0||data[2]!==0||data[3]!==0)return undefined;
 let lamports=0n;for(let i=11;i>=4;i--)lamports=(lamports<<8n)+BigInt(data[i]);
 return {type:"transfer",info:{source:keys[0],destination:keys[1],lamports:lamports.toString()}};
}
function makeIx(programIndex:number,accounts:number[],data:Uint8Array,keys:string[],stackHeight?:number|null):ParsedIx {
 const pid=keys[programIndex];if(!pid||accounts.some(i=>!keys[i]))throw Error("Instruction index out of range");
 const addresses=accounts.map(i=>keys[i]),parsed=systemTransfer(pid,addresses,data);
 return {programId:pid,accounts:addresses,data:encodeBase58(data),...(parsed?{parsed}:{}),...(stackHeight!==undefined?{stackHeight}:{})};
}
// Convert only verified full archived wire receipts; no inferred metadata or
// guessed address lookup. Existing jsonParsed receipts retain their semantics.
export function normalizeHistoryReceipt(value:unknown,signature:string):HistoryTx|null {
 if(!obj(value)||!obj(value.meta)||!saneInt(value.slot))return null;
 if(obj(value.transaction))return Array.isArray(value.transaction.signatures)&&value.transaction.signatures[0]===signature&&obj(value.transaction.message)&&Array.isArray(value.transaction.message.accountKeys)&&Array.isArray(value.transaction.message.instructions)?value as HistoryTx:null;
 if(!Array.isArray(value.transaction)||value.transaction[1]!=="base64"||typeof value.transaction[0]!=="string"||!hasCompleteWireMeta(value.meta))return null;
 try{
  const wire=decodeBase64(value.transaction[0]);if(!wire.length)return null;
  const meta=value.meta;let keys:string[],signatures:string[],n:number,version:number|string,instructions:ParsedIx[];
  if(wire[0]===V1_VERSION_PREFIX){
   const tx=parseTransactionV1(wire);keys=tx.staticAddresses;signatures=tx.signatures.map(encodeBase58);n=tx.numRequiredSignatures;version=1;
   instructions=tx.instructions.map(i=>makeIx(i.programIdIndex,i.accountIndices,i.data,keys));
  }else{
   const tx=VersionedTransaction.deserialize(wire),m=tx.message;n=m.header.numRequiredSignatures;
   keys=m.staticAccountKeys.map(k=>k.toBase58());signatures=tx.signatures.map(encodeBase58);version=tx.version;
   const lookups=m.addressTableLookups??[],w=lookups.reduce((a,l)=>a+l.writableIndexes.length,0),r=lookups.reduce((a,l)=>a+l.readonlyIndexes.length,0);
   const loaded=meta.loadedAddresses??{writable:[],readonly:[]};
   if(!Array.isArray(loaded.writable)||!Array.isArray(loaded.readonly)||loaded.writable.length!==w||loaded.readonly.length!==r)return null;
   keys.push(...loaded.writable,...loaded.readonly);
   instructions=m.compiledInstructions.map(i=>makeIx(i.programIdIndex,Array.from(i.accountKeyIndexes),i.data,keys));
  }
  if(signatures[0]!==signature||signatures.length!==n||!keys.every(isValidPubkey)||keys.length!==meta.preBalances.length||keys.length!==meta.postBalances.length||meta.preBalances.some((x:unknown)=>!saneInt(x))||meta.postBalances.some((x:unknown)=>!saneInt(x)))return null;
  const inner=meta.innerInstructions===null?null:meta.innerInstructions.map((group:any)=>{
   if(!saneInt(group.index)||!Array.isArray(group.instructions))throw Error("Invalid inner group");
   return {index:group.index,instructions:group.instructions.map((i:any)=>{
    if(!saneInt(i.programIdIndex)||!Array.isArray(i.accounts)||typeof i.data!=="string")throw Error("Incomplete compiled inner instruction");
    return makeIx(i.programIdIndex,i.accounts,decodeBase58(i.data),keys,i.stackHeight);
   })};
  });
  return {slot:value.slot,blockTime:value.blockTime??null,version,transaction:{signatures,message:{accountKeys:keys,header:{numRequiredSignatures:n},instructions}},meta:{...meta,innerInstructions:inner}} as HistoryTx;
 }catch{return null;}
}
