import { Connection, PublicKey, TransactionInstruction } from '@solana/web3.js';
import { SOL_MINT, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, decodeBase64 } from './codec.ts';
export const JUP6 = 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4';
export const RFQ = '61DFfeTKM7trxYcPQCM78bJ794ddZprZpAwAnLiwTpYH';
export const ATTEST = 'sighWH8KaiT7QhtV4w29ReVF8kG6D5yG3EQP1KYyGVF';
const ATA = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
const SYS = '11111111111111111111111111111111';
const PROGRAMS = [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID];
export const JUP_ORIGINS = ['https://jup.ag','https://www.jup.ag'];
export type SwapIntent = {kind: 'RFQ'|'attested AMM'|'AMM'; inputMint:string; outputMint:string; inputAmount:string; oldOutput:string; oldMin:string; slippageBps:number; taker:string};
export type RequotePreview = SwapIntent & {id:string; output:string; minimum:string; oldSlippageBps:number; feePayer:string; feeLamports:string; payerDelta:string; rawSim:string; savings:string; expiresAt:number; route:string};
export function canonicalAta(wallet:string,mint:string,program:string) { return PublicKey.findProgramAddressSync([new PublicKey(wallet).toBuffer(),new PublicKey(program).toBuffer(),new PublicKey(mint).toBuffer()],new PublicKey(ATA))[0].toBase58(); }
function isATA(addr:string,mint:string,wallet:string) { return PROGRAMS.some(p=>canonicalAta(wallet,mint,p)===addr); }
function guard(ok:unknown,msg:string):asserts ok { if (!ok) throw new Error('Jupiter replacement blocked: '+msg); }
const disc=(d:number[])=>Buffer.from(d).toString('hex');
const ATTESTED_DISCS=new Set([disc([160,117,44,52,220,77,81,64]),disc([37,46,249,126,201,162,56,202])]);
const routes = new Map([
  [disc([229,23,203,151,122,227,173,42]),{taker:1,src:2,dst:3,srcMint:-1,dstMint:5,extraDst:4,off:-19}],
  [disc([193,32,155,51,65,214,156,129]),{taker:2,src:3,dst:6,srcMint:7,dstMint:8,extraDst:-1,off:-19}],
  [disc([187,100,250,204,49,196,175,20]),{taker:0,src:1,dst:2,srcMint:3,dstMint:4,extraDst:7,off:8}],
  [disc([209,152,83,147,124,254,216,233]),{taker:1,src:2,dst:5,srcMint:6,dstMint:7,extraDst:-1,off:9}],
  [disc([160,117,44,52,220,77,81,64]),{taker:0,src:1,dst:2,srcMint:3,dstMint:4,extraDst:7,off:8}],
  [disc([37,46,249,126,201,162,56,202]),{taker:1,src:2,dst:5,srcMint:6,dstMint:7,extraDst:-1,off:9}],
]);
export async function parseIntent(ix:TransactionInstruction,wallet:string,conn:Connection,original=true):Promise<SwapIntent> {
  const program=ix.programId.toBase58(), d=Buffer.from(ix.data), k=(i:number)=>ix.keys[i]?.pubkey.toBase58()??'';
  let inputMint:string, outputMint:string, inputAmount:bigint, out:bigint, slippageBps:number;
  let kind:SwapIntent['kind'];
  if(program===RFQ) {
    guard(original && d.subarray(0,8).toString('hex')===disc([168,96,183,163,92,10,40,160]) && d.length===32,'unknown RFQ fill ABI');
    guard(k(0)===wallet && ix.keys[0].isSigner && ix.keys[1].isSigner,'RFQ taker/maker roles');
    inputMint=k(6); outputMint=k(8); guard(PROGRAMS.includes(k(7))&&PROGRAMS.includes(k(9)),'unknown token program');
    guard(isATA(k(2),inputMint,wallet)||(inputMint===SOL_MINT&&k(2)===RFQ),'RFQ input is not the connected wallet');
    guard(isATA(k(4),outputMint,wallet)||(outputMint===SOL_MINT&&k(4)===RFQ),'RFQ destination is not the connected wallet');
    guard(k(10)===SYS,'unexpected RFQ system program');
    inputAmount=d.readBigUInt64LE(8);out=d.readBigUInt64LE(16);slippageBps=0;kind='RFQ';
  } else {
    guard(program===JUP6,'not Jupiter routing'); const discriminator=d.subarray(0,8).toString('hex'); const r=routes.get(discriminator); guard(r,'unsupported or non-ExactIn Jupiter route');
    guard(original||!ATTESTED_DISCS.has(discriminator),'fresh route still requires attestation');
    guard(k(r.taker)===wallet&&ix.keys[r.taker].isSigner,'route taker differs from connected wallet');
    outputMint=k(r.dstMint); inputMint=k(r.srcMint);
    if(r.srcMint<0) {
      if(isATA(k(r.src),SOL_MINT,wallet)) inputMint=SOL_MINT;
      else { const a=await conn.getParsedAccountInfo(new PublicKey(k(r.src)),'confirmed'); const raw=a.value?.data; const p=raw && !Buffer.isBuffer(raw) ? raw.parsed?.info : null; guard(p?.owner===wallet&&typeof p.mint==='string','cannot prove source token ownership');inputMint=p.mint; }
    }
    guard(isATA(k(r.src),inputMint,wallet)&&isATA(k(r.dst),outputMint,wallet),'noncanonical or third-party input/output account');
    if(r.extraDst>=0) guard([JUP6,k(r.dst)].includes(k(r.extraDst)),'third-party destination override');
    const off=r.off<0?d.length+r.off:r.off;guard(off>=8&&d.length>=off+18,'truncated route');
    inputAmount=d.readBigUInt64LE(off);out=d.readBigUInt64LE(off+8);slippageBps=d.readUInt16LE(off+16);
    kind=(ATTESTED_DISCS.has(discriminator)&&ix.keys.some(x=>x.pubkey.toBase58()===ATTEST)||ix.keys.some(x=>x.pubkey.toBase58()===ATTEST&&x.isSigner))?'attested AMM':'AMM';guard(!original||kind==='attested AMM','no attestation to replace');
  }
  guard(inputMint!==outputMint&&inputAmount>0n&&out>0n&&slippageBps<=1000,'invalid amount or slippage above 10%');
  return {kind,inputMint,outputMint,inputAmount:inputAmount.toString(),oldOutput:out.toString(),oldMin:(out*BigInt(10000-slippageBps)/10000n).toString(),slippageBps,taker:wallet};
}
type ApiIx={programId:string;accounts:Array<{pubkey:string;isSigner:boolean;isWritable:boolean}>;data:string};
function ixFromApi(i:ApiIx) { return new TransactionInstruction({programId:new PublicKey(i.programId),keys:i.accounts.map(a=>({pubkey:new PublicKey(a.pubkey),isSigner:a.isSigner,isWritable:a.isWritable})),data:Buffer.from(decodeBase64(i.data))}); }
// Jupiter returns canonical ATA creations and optional native wrap/unwrap. Do not
// authorize unrelated setup, platform receivers, arbitrary tips, or new signers.
export function validateAncillary(ix:TransactionInstruction,intent:SwapIntent,allowedSponsor?:string) {
 const p=ix.programId.toBase58(), k=(i:number)=>ix.keys[i]?.pubkey.toBase58()??'', d=Buffer.from(ix.data), w=intent.taker;
 const wrap=canonicalAta(w,SOL_MINT,TOKEN_PROGRAM_ID);
 if(p===ATA) {guard((d.length===0||d.length===1&&d[0]===1)&&(k(0)===w||k(0)===allowedSponsor)&&k(2)===w&&[intent.inputMint,intent.outputMint].includes(k(3))&&PROGRAMS.includes(k(5))&&canonicalAta(w,k(3),k(5))===k(1)&&k(4)===SYS,'unexpected ATA setup');return;}
 if(p===SYS) {guard(intent.inputMint===SOL_MINT&&d.length===12&&d.readUInt32LE(0)===2&&k(0)===w&&k(1)===wrap&&d.readBigUInt64LE(4)===BigInt(intent.inputAmount),'unexpected SOL transfer');return;}
 if(p===TOKEN_PROGRAM_ID) {guard(d.length===1&&((d[0]===17&&k(0)===wrap)||(d[0]===9&&k(0)===wrap&&k(1)===w&&k(2)===w)),'unexpected token setup or close');return;}
 throw new Error('Jupiter replacement blocked: unrelated ancillary program '+p);
}
export async function fetchReplacement(intent:SwapIntent,conn:Connection) {
 const bps=intent.kind==='RFQ'?50:intent.slippageBps;
 const qs=new URLSearchParams({inputMint:intent.inputMint,outputMint:intent.outputMint,amount:intent.inputAmount,slippageBps:String(bps),swapMode:'ExactIn',restrictIntermediateTokens:'true'});
 const base='https://lite-api.jup.ag/swap/v1';
 const qres=await fetch(base+'/quote?'+qs,{redirect:'error',signal:AbortSignal.timeout(15000)});guard(qres.ok,'Metis quote HTTP '+qres.status);const q=await qres.json() as any;
 guard(q.inputMint===intent.inputMint&&q.outputMint===intent.outputMint&&q.inAmount===intent.inputAmount&&q.swapMode==='ExactIn'&&q.slippageBps===bps&&/^\d+$/.test(q.outAmount)&&/^\d+$/.test(q.otherAmountThreshold)&&BigInt(q.otherAmountThreshold)>0n&&BigInt(q.otherAmountThreshold)<=BigInt(q.outAmount)&&!q.platformFee?.amount,'quote does not match wallet intent');
 const sr=await fetch(base+'/swap-instructions',{method:'POST',headers:{'content-type':'application/json'},redirect:'error',signal:AbortSignal.timeout(15000),body:JSON.stringify({userPublicKey:intent.taker,quoteResponse:q,wrapAndUnwrapSol:true,dynamicComputeUnitLimit:false})});guard(sr.ok,'Metis instructions HTTP '+sr.status);const s=await sr.json() as any;
 guard(s.swapInstruction&&!s.tokenLedgerInstruction&&!(s.otherInstructions?.length),'unexpected swap instructions');
 const swap=ixFromApi(s.swapInstruction), parsed=await parseIntent(swap,intent.taker,conn,false);
 guard(parsed.kind==='AMM'&&parsed.inputMint===intent.inputMint&&parsed.outputMint===intent.outputMint&&parsed.inputAmount===intent.inputAmount&&parsed.oldOutput===q.outAmount&&parsed.slippageBps===bps,'replacement ABI economics mismatch');
 // Quote price threshold and encoded slippage may round by one atomic unit.
 guard(BigInt(parsed.oldMin)<=BigInt(q.otherAmountThreshold)&&BigInt(q.otherAmountThreshold)-BigInt(parsed.oldMin)<=1n,'replacement minimum mismatch');
 const before:TransactionInstruction[]=(s.setupInstructions??[]).map(ixFromApi),after:TransactionInstruction[]=s.cleanupInstruction?[ixFromApi(s.cleanupInstruction)]:[];
 for(const ix of [...before,...after]) validateAncillary(ix,intent);
 const ixs=[...before,swap,...after];
 guard(ixs.every(ix=>ix.keys.every(a=>a.pubkey.toBase58()!==ATTEST&&(!a.isSigner||a.pubkey.toBase58()===intent.taker))),'external signer or attestation persists');
 return {ixs,out:q.outAmount as string,min:parsed.oldMin,bps,route:(q.routePlan??[]).map((r:any)=>String(r.swapInfo?.label??'AMM')).join(' → ').slice(0,160)};
}
