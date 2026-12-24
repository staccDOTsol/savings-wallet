import {normalizeHistoryReceipt} from "./extraction-wire-history.ts";
import {loadLocalReceipts,saveLocalReceipts,receiptScope} from "./extraction-local-cache.ts";
import { decodeBase58, decodeBase64, encodeBase58, SOL_MINT, USDC_MINT, COMPUTE_BUDGET_PROGRAM_ID, SYSTEM_PROGRAM_ID, LP_ZAP_PROGRAM_ID, isValidPubkey, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID } from "./codec.ts";
import { VIXEN_CATALOG } from "./vixen-catalog.ts";

type Field = [string, unknown];
type Program = { name: string; parser: string; instructions: Record<string, {disc: number[]; accounts: string[]}>; events: Record<string, {disc: number[]; fields: Field[]}> };
export const CATALOG = VIXEN_CATALOG as unknown as Record<string, Program>;
export const CATALOG_COMMIT = "a798bc41ff83baa6882ec625cde9caccea657ffc";
export const CATALOG_SOURCE = "https://github.com/rpcpool/yellowstone-vixen/tree/" + CATALOG_COMMIT;
export const BUILT_INS = {
 "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA":"SPL Token",
 "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb":"Token-2022",
 "SPoo1Ku8WFXoNDMHPsrGSTSG1Y47rzgn41SLUNakuHy":"SPL Stake Pool",
 "BPFLoaderUpgradeab1e11111111111111111111111":"Upgradeable BPF Loader",
};
const JITO_TIPS = new Set([
 "96gYZGLnJYVFmbjzopPSU6QiEV5fGqZNyN9nmNhvrZU5",
 "HFqU5x63VTqvQss8hp11i4wVV8bD44PvwucfZ2bU7gRe",
 "Cw8CFyM9FkoMi7K7Crf6HNQqf4uEMzpKw6QNghXLvLkY",
 "ADaUMid9yfUytqMBgopwjb2DTLSokTSzL1zt6iGPaS49",
 "DfXygSm4jCyNCybVYYK6DwvWqjKee8pbDmJGcLWNDXjh",
 "ADuUkR4vqLUMWXxW9gh6D6L8pMSawimctcNZ5pGwDcEt",
 "DttWaMuVvTiduZRnguLF7jNxTgiMBZ1hyAumKUiL2KRL",
 "3AVi9Tg9Uo68tJfuvoKvqKNWKkC5wPdSSdeBnizKZ6jT",
]);
const PRECOMPILES = new Set(["Ed25519SigVerify111111111111111111111111111","KeccakSecp256k11111111111111111111111111111","Secp256r1SigVerify1111111111111111111111111"]);
const ANCHOR_EVENT_CPI = [228,69,165,46,81,203,154,29];
const USDT_MINT="Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
const QUOTES = new Set([SOL_MINT, USDC_MINT]);
const SAVINGS_QUOTES = new Set([SOL_MINT,USDC_MINT]);

export type ParsedIx = {programId:string; accounts?:string[]; data?:string; parsed?:{type:string;info:Record<string,unknown>}; stackHeight?:number | null};
type Key = string | {pubkey:string;signer?:boolean;writable?:boolean};
type TokenBalance = {accountIndex:number;mint:string;owner?:string;uiTokenAmount:{amount:string;decimals:number}};
export type HistoryTx = {slot:number;blockTime:number|null;version?:number|string;transaction:{signatures:string[];message:{accountKeys:Key[];header?:{numRequiredSignatures:number};instructions:ParsedIx[]}};meta:{fee:number;err:unknown;preBalances:number[];postBalances:number[];preTokenBalances?:TokenBalance[];postTokenBalances?:TokenBalance[];innerInstructions?:{index:number;instructions:ParsedIx[]}[]|null;logMessages?:string[]|null;computeUnitsConsumed?:number}|null};
export type FeeLine = {mint:string;decimals:number;amount:bigint;category:"amm"|"launchpad"|"aggregator"|"token-transfer";program:string;event:string;signature:string};
export type Delta = {mint:string;decimals:number;amount:bigint};
export type Trade = {asset:string;assetDecimals:number;quote:string;quoteDecimals:number;assetAmount:bigint;quoteAmount:bigint;side:"buy"|"sell";price:number;source:"wallet-token-balances"|"pump-event"|"jupiter-route-events";time:number;slot:number;signature:string};
export type TxAnalysis = {signature:string;slot:number;time:number|null;failed:boolean;networkFee:bigint;baseFee:bigint;priorityFee:bigint;unsplitFee:bigint;tip:bigint;fees:FeeLine[];programs:string[];instructions: string[];trade:Trade|null;deltas:Delta[];unknownFee:boolean;ambiguous:boolean;alreadySaved:boolean;replayLegs:Delta[];ownedAccounts:string[];openingBalances:Delta[];spotImpactBps:number[];spotShortfallBps:number[];};

const bigint = (value:unknown):bigint|null => {try {if(typeof value==="bigint")return value; if(typeof value==="string" && /^-?\d+$/.test(value))return BigInt(value); if(typeof value==="number" && Number.isSafeInteger(value))return BigInt(value); }catch{}return null};
const key = (v:Key):string => typeof v==="string"?v:v.pubkey;
const bytes=(s?:string):Uint8Array=>{try{return s?decodeBase58(s):new Uint8Array()}catch{return new Uint8Array()}};
const prefix=(d:Uint8Array,p:number[])=>p.length>0&&p.every((v,i)=>d[i]===v);
const qty=(a:bigint,dec:number)=>Number(a)/10**dec;
const abs=(v:bigint)=>v<0n?-v:v;
function numberLE(d:Uint8Array,o:number,n:number,signed=false):bigint {if(o+n>d.length)throw Error("short event");let x=0n;for(let i=n-1;i>=0;i--)x=(x<<8n)|BigInt(d[o+i]);return signed&&x>=1n<<BigInt(n*8-1)?x-(1n<<BigInt(n*8)):x;}
function eventDecode(data:Uint8Array,fields:Field[]):Record<string,string|bigint|boolean> {
 let pos=8;const values:Record<string,string|bigint|boolean>={};
 for (const [name,t] of fields) {
  if(t==="pubkey"||t==="publicKey"){if(pos+32>data.length)break;values[name]=encodeBase58(data.slice(pos,pos+32));pos+=32;}
  else if(t==="bool"){if(pos>=data.length||data[pos]>1)break;values[name]=Boolean(data[pos++]);}
  else if(typeof t==="string" && /^[ui](8|16|32|64|128)$/.test(t)){const n=Number(t.slice(1))/8;if(pos+n>data.length)break;values[name]=numberLE(data,pos,n,t[0]==="i");pos+=n;}
  else break; // Never infer offset after an unsupported variable/defined type.
 }
 return values;
}
function decodeInstruction(ix:ParsedIx):{name:string;accounts:Record<string,string>}|null {
 const p=CATALOG[ix.programId];if(!p)return null;const b=bytes(ix.data);
 const native=p.parser==="raydium-amm-v4-parser";
 // Native tags map to deployed Raydium AMM instruction enum. Other names remain catalog-only.
 const nativeName=({9:"swapBaseIn",11:"swapBaseOut"} as Record<number,string>)[b[0]];
 const entry=Object.entries(p.instructions).find(([name,desc])=>native?nativeName===name:prefix(b,desc.disc));
 if(!entry)return null;const [name,desc]=entry, a:Record<string,string>={};
 for(let i=0;i<desc.accounts.length;i++){const v=ix.accounts?.[i];if(v)a[desc.accounts[i]]=v;}
 return {name,accounts:a};
}
function instructionList(tx:HistoryTx):ParsedIx[]{return [...tx.transaction.message.instructions,...(tx.meta?.innerInstructions??[]).flatMap(x=>x.instructions)]}
function feeParts(tx:HistoryTx,pays:boolean){const total=pays?bigint(tx.meta?.fee)??0n:0n;let sigs=BigInt(tx.transaction.signatures.length);let hasPrice=false;
 for(const ix of tx.transaction.message.instructions){const b=bytes(ix.data);if(PRECOMPILES.has(ix.programId)){if(!b.length)return {networkFee:total,baseFee:0n,priorityFee:0n,unsplitFee:total};sigs+=BigInt(b[0]);}
 if(ix.programId===COMPUTE_BUDGET_PROGRAM_ID && (b[0]===3||b[0]===0||/price|requestUnits/i.test(ix.parsed?.type??"")))hasPrice=true;}
 const base=sigs*5000n;
 if(total<base||(!hasPrice&&total!==base))return{networkFee:total,baseFee:0n,priorityFee:0n,unsplitFee:total};
 return{networkFee:total,baseFee:base,priorityFee:total-base,unsplitFee:0n};
}
function signedWallet(tx:HistoryTx,wallets:Set<string>){return tx.transaction.message.accountKeys.some((k,i)=>wallets.has(key(k))&&(typeof k==="string"?i<(tx.transaction.message.header?.numRequiredSignatures??tx.transaction.signatures.length):k.signer));}
export function analyzeTx(tx:HistoryTx,wallets:Set<string>,extraDecimals:ReadonlyMap<string,number>=new Map()):TxAnalysis {
 const meta=tx.meta, signature=tx.transaction.signatures[0],keys=tx.transaction.message.accountKeys.map(key), ix=instructionList(tx);
 const failed=!meta||meta.err!==null, signed=signedWallet(tx,wallets);
 const out:TxAnalysis={signature,slot:tx.slot,time:tx.blockTime,failed,...feeParts(tx,wallets.has(keys[0])),tip:0n,fees:[],programs:[],instructions:[],trade:null,deltas:[],unknownFee:false,ambiguous:false,alreadySaved:ix.some(i=>i.programId===LP_ZAP_PROGRAM_ID),replayLegs:[],ownedAccounts:[],openingBalances:[],spotImpactBps:[],spotShortfallBps:[]};
 const covered=ix.map(i=>({i,decoded:decodeInstruction(i)})).filter(x=>CATALOG[x.i.programId]||BUILT_INS[x.i.programId as keyof typeof BUILT_INS]);
 out.programs=[...new Set(covered.map(x=>x.i.programId))];
 out.instructions=covered.flatMap(x=>x.decoded?[CATALOG[x.i.programId].name+" · "+x.decoded.name]:[]);
 if(failed||!meta)return out;
 for(const i of ix){const info=i.parsed?.info;if(i.programId===SYSTEM_PROGRAM_ID&&i.parsed?.type==="transfer"&&info&&typeof info.source==="string"&&wallets.has(info.source)&&typeof info.destination==="string"&&JITO_TIPS.has(info.destination))out.tip+=bigint(info.lamports)??0n;}
 const balances=[...(meta.preTokenBalances??[]),...(meta.postTokenBalances??[])];
 const tokenAccounts=new Map<string,{mint:string;decimals:number;owner?:string}>();
 const ownerByIndex=new Map<number,string>();
 for(const b of balances){if(b.owner)ownerByIndex.set(b.accountIndex,b.owner);if(keys[b.accountIndex])tokenAccounts.set(keys[b.accountIndex],{mint:b.mint,decimals:b.uiTokenAmount.decimals,owner:b.owner});}
 const mintDec=new Map<string,number>([...extraDecimals,[SOL_MINT,9],[USDC_MINT,6]]);
 for(const b of balances){mintDec.set(b.mint,b.uiTokenAmount.decimals);}
 const opening=new Map<string,Delta>();
 for(const b of meta.preTokenBalances??[])if(wallets.has(b.owner??ownerByIndex.get(b.accountIndex)??"")){const amount=bigint(b.uiTokenAmount.amount);if(amount!==null){const old=opening.get(b.mint);opening.set(b.mint,{mint:b.mint,decimals:b.uiTokenAmount.decimals,amount:(old?.amount??0n)+amount});}}
 out.openingBalances=[...opening.values()];
 const owned=new Map<string,Delta>();
 for(const [list,sign] of [[meta.preTokenBalances??[],-1n],[meta.postTokenBalances??[],1n]] as const)for(const b of list){if(!wallets.has(b.owner??ownerByIndex.get(b.accountIndex)??""))continue;const amount=bigint(b.uiTokenAmount.amount);if(amount===null)continue;const old=owned.get(b.mint);owned.set(b.mint,{mint:b.mint,decimals:b.uiTokenAmount.decimals,amount:(old?.amount??0n)+sign*amount});}
 out.deltas=[...owned.values()].filter(d=>d.amount!==0n);
 out.ownedAccounts=[...tokenAccounts].filter(([,v])=>v.owner&&wallets.has(v.owner)).map(([a])=>a);
 const activeTrade=covered.filter(x=>x.decoded&&/swap|^buy|^sell|route|exchange|trade/i.test(x.decoded.name));
 // Successful instruction logs only; maintain invocation stack so another program cannot spoof events.
 const stack:string[]=[];const logEvents:{program:string;name:string;v:Record<string,string|bigint|boolean>}[]=[];
 const cpiEvents:typeof logEvents=[];
 const parse=(pid:string,data:Uint8Array,dest:typeof logEvents)=>{const p=CATALOG[pid];if(!p)return;for(const [name,e] of Object.entries(p.events))if(prefix(data,e.disc)){dest.push({program:pid,name,v:eventDecode(data,e.fields)});break;}};
 for(const line of meta.logMessages??[]){const open=/^Program ([A-Za-z0-9]+) invoke \[\d+\]$/.exec(line);if(open){stack.push(open[1]);continue;}const close=/^Program ([A-Za-z0-9]+) (?:success|failed:.*)$/.exec(line);if(close){if(stack.at(-1)===close[1])stack.pop();else stack.length=0;continue;}if(line.startsWith("Program data: ")&& stack.length){try{parse(stack.at(-1)!,decodeBase64(line.slice(14)),logEvents);}catch{}}}
 for(const i of ix){const b=bytes(i.data);if(prefix(b,ANCHOR_EVENT_CPI))parse(i.programId,b.slice(8),cpiEvents);}
 // A venue may log its event as well as self-CPI; use CPI when present for that venue.
 const events=[...cpiEvents,...logEvents.filter(e=>!cpiEvents.some(c=>c.program===e.program))];
 const matchedTradeEvents=new Set<string>();
 for(const e of events){const p=CATALOG[e.program],v=e.v;
  if(!/^(TradeEvent|BuyEvent|SellEvent|SwapEvent|Swap|Traded|FeeEvent|EvtSwap)$/.test(e.name))continue;
  const user=v.user??v.sender??v.from;
  const matches=activeTrade.filter(a=>a.i.programId===e.program&&a.decoded);
  // Require exact ownership when event carries a user, otherwise a uniquely identified wallet-owned route.
  const direct=typeof user==="string"&&wallets.has(user);
  const routeOwner=matches.some(a=>Object.entries(a.decoded!.accounts).some(([n,x])=>/^(payer|user|tokenAuthority|user_transfer_authority|sender)$/i.test(n)&&wallets.has(x)));
  if(!direct&&!routeOwner&&!(signed&&matches.length===1&&out.deltas.some(d=>d.amount<0n)&&out.deltas.some(d=>d.amount>0n)))continue;
  if(typeof user==="string"&&!wallets.has(user)&&!routeOwner)continue;
  if(matches.length!==1 && !direct)continue;
  const a=matches.length===1?matches[0].decoded!.accounts:{};
  const amount=(field:string)=>typeof v[field]==="bigint"?v[field] as bigint:null;
  const add=(mint:string|undefined,fields:string[],category:FeeLine["category"])=>{
   if(!mint||!mintDec.has(mint)||fields.some(f=>amount(f)===null))return false;
   const sum=fields.reduce((s,f)=>s+amount(f)!,0n);
   if(sum<0n)return false;
   if(sum)out.fees.push({mint,decimals:mintDec.get(mint)!,amount:sum,category,program:e.program,event:e.name+":"+fields.join("+"),signature});return true;
  };
  const tokenMint=(addr:string|undefined)=>addr?tokenAccounts.get(addr)?.mint:undefined;
  let complete=false;
  if(p.parser==="pumpfun-parser"&&e.name==="TradeEvent"&&direct){complete=add(SOL_MINT,["fee","creator_fee"],"launchpad");
   const mint=v.mint,sol=amount("sol_amount"),token=amount("token_amount"),fee=amount("fee"),creator=amount("creator_fee");
   if (complete&&typeof mint==="string"&&mintDec.has(mint)&&sol!==null&&token!==null&&fee!==null&&creator!==null&&token>0n&&tx.blockTime!==null&&activeTrade.filter(x=>x.i.programId===e.program).length===1&&activeTrade.length===1) {
    const buy=v.is_buy===true,quote=buy?sol+fee+creator:sol-fee-creator;
    if(quote>0n)out.trade={asset:mint,assetDecimals:mintDec.get(mint)!,quote:SOL_MINT,quoteDecimals:9,assetAmount:token,quoteAmount:quote,side:buy?"buy":"sell",price:qty(quote,9)/qty(token,mintDec.get(mint)!),source:"pump-event",time:tx.blockTime,slot:tx.slot,signature};
   }
  } else if(p.parser==="pump-swaps-parser"&&direct){complete=add(a.quote_mint??tokenMint(v.user_quote_token_account as string),["lp_fee","protocol_fee","coin_creator_fee"],"amm");}
  else if(p.parser==="jupiter-swap-parser"&&e.name==="FeeEvent"&&typeof v.account==="string"&&!wallets.has(tokenAccounts.get(v.account)?.owner??"")&&!wallets.has(v.account))complete=add(typeof v.mint==="string"?v.mint:undefined,["amount"],"aggregator");
  else if(p.parser==="moonshot-parser"&&direct)complete=add(typeof v.costToken==="string"?(v.costToken===SYSTEM_PROGRAM_ID?SOL_MINT:v.costToken):undefined,["dexFee","helioFee"],"launchpad");
  else if(p.parser==="orca-whirlpool-parser"&&e.name==="Traded"&&matches.length===1){
   const mint=v.aToB?(a.tokenMintA??tokenMint(a.tokenVaultA)):(a.tokenMintB??tokenMint(a.tokenVaultB));
   complete=add(mint,["lpFee","protocolFee"],"amm");
   const output=v.aToB?(a.tokenMintB??tokenMint(a.tokenVaultB)):(a.tokenMintA??tokenMint(a.tokenVaultA));
   add(mint,["inputTransferFee"],"token-transfer");add(output,["outputTransferFee"],"token-transfer");
   // Historical before/after sqrt prices are emitted by the on-chain Whirlpool program.
   // This is spot movement plus a combined spot-vs-fill shortfall, not a signed executable quote.
   const pre=amount("preSqrtPrice"),post=amount("postSqrtPrice"),actualIn=amount("inputAmount"),actualOut=amount("outputAmount");
   if(pre&&post&&actualIn&&actualOut&&v.aToB!==undefined){
    const ratio=(Number(post)/Number(pre))**2, rawSpot=(Number(pre)/2**64)**2;
    const impact=(1-(v.aToB?ratio:1/ratio))*10000;
    const expected=Number(actualIn)*(v.aToB?rawSpot:1/rawSpot);
    const shortfall=(1-Number(actualOut)/expected)*10000;
    if(Number.isFinite(impact))out.spotImpactBps.push(impact);
    if(Number.isFinite(shortfall))out.spotShortfallBps.push(shortfall);
   }
  }else if(p.parser==="meteora-parser"&&e.name==="Swap"){complete=add(v.swapForY?a.tokenXMint:a.tokenYMint,["fee"],"amm");}
  else if(p.parser==="raydium-cpmm-parser"&&e.name==="SwapEvent"){
   // trade_fee is charged in input; creator fee direction is explicit in the pinned IDL.
   const mi=typeof v.input_mint==="string"?v.input_mint:undefined,mo=typeof v.output_mint==="string"?v.output_mint:undefined;
   complete=add(mi,["trade_fee"],"amm")&&add(v.creator_fee_on_input?mi:mo,["creator_fee"],"amm");
   add(mi,["input_transfer_fee"],"token-transfer");add(mo,["output_transfer_fee"],"token-transfer");
  }else if(p.parser==="raydium-launchpad-parser"&&e.name==="TradeEvent"&&matches.length===1)complete=add(a.quote_token_mint,["protocol_fee","platform_fee","creator_fee","share_fee"],"launchpad");
  else if(p.parser==="raydium-clmm-parser"&&e.name==="SwapEvent"){
   add(a.inputVaultMint??tokenMint(a.inputVault),[v.zeroForOne?"transferFee0":"transferFee1"],"token-transfer");
   add(a.outputVaultMint??tokenMint(a.outputVault),[v.zeroForOne?"transferFee1":"transferFee0"],"token-transfer");
  }
  if(complete)matchedTradeEvents.add(e.program);
 }
 out.unknownFee=activeTrade.some(a=>!matchedTradeEvents.has(a.i.programId));
 // Net wallet token amount, exact swap counterpart only. Native SOL not reconstructed from net
 // lamports because rent, unrelated transfers and account closures are inseparable without a trade event.
 if(!out.trade&&activeTrade.length>0&&out.deltas.length===2&&tx.blockTime!==null&&signed){
  const [x,y]=out.deltas;
  const q=QUOTES.has(x.mint)&&!QUOTES.has(y.mint)?x:QUOTES.has(y.mint)&&!QUOTES.has(x.mint)?y:null;
  const a=q===x?y:q===y?x:null;
  if(q&&a&&q.amount*a.amount<0n){const asset=abs(a.amount),quote=abs(q.amount);out.trade={asset:a.mint,assetDecimals:a.decimals,quote:q.mint,quoteDecimals:q.decimals,assetAmount:asset,quoteAmount:quote,side:a.amount>0n?"buy":"sell",price:qty(quote,q.decimals)/qty(asset,a.decimals),source:"wallet-token-balances",time:tx.blockTime,slot:tx.slot,signature};}
 }
 if(!out.trade&&tx.blockTime!==null&&signed){
  const routes=activeTrade.filter(a=>CATALOG[a.i.programId].parser==="jupiter-swap-parser"&&/route/i.test(a.decoded!.name)&&Object.entries(a.decoded!.accounts).some(([n,x])=>n==="user_transfer_authority"&&wallets.has(x)));
  const jet=events.filter(e=>CATALOG[e.program].parser==="jupiter-swap-parser");
  if(routes.length===1&&!jet.some(e=>e.name==="FeeEvent")){
   const net=new Map<string,bigint>();let valid=false;
   for(const e of jet.filter(e=>e.name==="SwapEvent")){const v=e.v,im=v.input_mint,om=v.output_mint,ia=v.input_amount,oa=v.output_amount;if(typeof im!=="string"||typeof om!=="string"||typeof ia!=="bigint"||typeof oa!=="bigint"){valid=false;break;}valid=true;net.set(im,(net.get(im)??0n)-ia);net.set(om,(net.get(om)??0n)+oa);}
   const legs=[...net].filter(([,n])=>n!==0n);
   if(valid&&legs.length===2&&legs[0][1]*legs[1][1]<0n){
    const q=legs.find(([m])=>QUOTES.has(m)),a=legs.find(([m])=>!QUOTES.has(m));
    if(q&&a&&mintDec.has(a[0])&&mintDec.has(q[0])){
     const walletAsset=out.deltas.find(d=>d.mint===a[0]), walletQuote=out.deltas.find(d=>d.mint===q[0]);
     // Actual token leg reconciled; native SOL unwrap can leave no token delta.
     if(walletAsset?.amount===a[1]&&(!walletQuote&&q[0]===SOL_MINT||walletQuote?.amount===q[1])){
      const ad=mintDec.get(a[0])!,qd=mintDec.get(q[0])!;out.trade={asset:a[0],assetDecimals:ad,quote:q[0],quoteDecimals:qd,assetAmount:abs(a[1]),quoteAmount:abs(q[1]),side:a[1]>0n?"buy":"sell",price:qty(abs(q[1]),qd)/qty(abs(a[1]),ad),source:"jupiter-route-events",time:tx.blockTime,slot:tx.slot,signature};
     }
    }
   }
  }
 }
 out.ambiguous=activeTrade.length>0&&!out.trade;
 // Cover stable-to-stable (SOL/USDC included) too; only actual two-leg observed swaps.
 if(activeTrade.length>0&&out.deltas.length===2&&out.deltas[0].amount*out.deltas[1].amount<0n&&signed)
  out.replayLegs=out.deltas.filter(d=>SAVINGS_QUOTES.has(d.mint));
 if(out.trade&&!out.replayLegs.some(d=>d.mint===out.trade!.quote))
  out.replayLegs.push({mint:out.trade.quote,decimals:out.trade.quoteDecimals,amount:out.trade.quoteAmount});
 return out;
}

export type BasisRow={asset:string;quote:string;qty:number;cost:number;realized:number;lastPrice:number;lastTime:number;unknownQty:number};
export type Realized={asset:string;quote:string;pnl:number;time:number;signature:string;price:number;amount:number};
export type Fumble={asset:string;quote:string;value:number;time:number;laterTime:number};
export type HistorySummary={totalNetwork:bigint;base:bigint;priority:bigint;unsplit:bigint;tips:bigint;fees:FeeLine[];unknownFeeTx:number;ambiguousTx:number;rows:BasisRow[];realizations:Realized[];replay:{mint:string;decimals:number;saved:bigint;rake:bigint;trades:number}[];worstFumble:Fumble|null;worstFumbles:Fumble[];monthly:{month:string;quote:string;pnl:number;trades:number}[];};
export function summarize(txs:TxAnalysis[],bps=45):HistorySummary{
 const s:HistorySummary={totalNetwork:0n,base:0n,priority:0n,unsplit:0n,tips:0n,fees:[],unknownFeeTx:0,ambiguousTx:0,rows:[],realizations:[],replay:[],worstFumble:null,worstFumbles:[],monthly:[]};
 const basis=new Map<string,BasisRow>(), unknown=new Map<string,number>();
 const replay=new Map<string,HistorySummary["replay"][number]>();
 const daily=new Map<string,HistorySummary["monthly"][number]>();
 const tradesByPair=new Map<string,Trade[]>();
 const basisByAsset=new Map<string,BasisRow[]>();
 const forAsset=(mint:string)=>basisByAsset.get(mint)??[];
 const ordered=[...txs].sort((a,b)=>a.slot-b.slot||(a.time??0)-(b.time??0)); // caller preserves chain order within slot
 for(const t of ordered){
  s.totalNetwork+=t.networkFee;s.base+=t.baseFee;s.priority+=t.priorityFee;s.unsplit+=t.unsplitFee;s.tips+=t.tip;s.fees.push(...t.fees);s.unknownFeeTx+=Number(t.unknownFee);s.ambiguousTx+=Number(t.ambiguous);
  if(t.failed)continue;
  // A first observed nonzero pre-balance (or subsequently observed unaccounted
  // inventory) is not a purchase in this scan. Its basis is unknown.
  for(const d of t.openingBalances){if(QUOTES.has(d.mint))continue;const observed=qty(d.amount,d.decimals),known=forAsset(d.mint).reduce((n,r)=>n+r.qty,0),u=unknown.get(d.mint)??0;
   if(observed>known+u+Math.max(1e-12,observed*1e-12))unknown.set(d.mint,observed-known);
  }
  for(const d of t.deltas){if(t.trade&&(d.mint===t.trade.asset||d.mint===t.trade.quote))continue;if(QUOTES.has(d.mint))continue;const delta=qty(d.amount,d.decimals);
   // A transferred asset destroys provenance of the outgoing cost basis unless we know its origin.
   if(delta<0){let remaining=-delta;const u=unknown.get(d.mint)??0,rows=forAsset(d.mint).filter(r=>r.qty>0);
    if(u>0||rows.length>1){const total=u+rows.reduce((n,r)=>n+r.qty,0);for(const r of rows){r.qty=0;r.cost=0;}unknown.set(d.mint,Math.max(0,total-remaining));}
    else for(const r of rows){const n=Math.min(r.qty,remaining);r.cost*=r.qty>0?(r.qty-n)/r.qty:0;r.qty-=n;remaining-=n;}}

   else unknown.set(d.mint,(unknown.get(d.mint)??0)+delta);
  }
  if(!t.alreadySaved){for(const leg of t.replayLegs){const lock=abs(leg.amount)*BigInt(bps)/10000n;if(lock>0n){const rake=lock/10n;const p=replay.get(leg.mint)??{mint:leg.mint,decimals:leg.decimals,saved:0n,rake:0n,trades:0};p.saved+=lock-rake;p.rake+=rake;p.trades++;replay.set(leg.mint,p);}}}
  const tr=t.trade;if(!tr)continue;
  const k=tr.asset+":"+tr.quote, amount=qty(tr.assetAmount,tr.assetDecimals), cost=qty(tr.quoteAmount,tr.quoteDecimals);
  let r=basis.get(k);if(!r){r={asset:tr.asset,quote:tr.quote,qty:0,cost:0,realized:0,lastPrice:tr.price,lastTime:tr.time,unknownQty:0};basis.set(k,r);basisByAsset.set(tr.asset,[...forAsset(tr.asset),r]);}
  const pair=tradesByPair.get(k)??[];pair.push(tr);tradesByPair.set(k,pair);
  r.lastPrice=tr.price;r.lastTime=tr.time;
  if(tr.side==="buy"){r.qty+=amount;r.cost+=cost;}
  else {
   const otherBasis=forAsset(tr.asset).some(x=>x.quote!==tr.quote&&x.qty>1e-12);
   const u=unknown.get(tr.asset)??0;
   // Unknown opening/transferred lots and cross-quote positions cannot be assigned a cost basis.
   if(u<=1e-12&&!otherBasis&&amount<=r.qty+1e-12&&r.qty>0){
    const q=Math.min(amount,r.qty),avg=r.cost/r.qty,pnl=cost-q*avg;r.qty-=q;r.cost-=q*avg;r.realized+=pnl;
    const item={asset:tr.asset,quote:tr.quote,pnl,time:tr.time,signature:tr.signature,price:tr.price,amount:q};s.realizations.push(item);
    const month=new Date(tr.time*1000).toISOString().slice(0,7),mk=month+":"+tr.quote;const m=daily.get(mk)??{month,quote:tr.quote,pnl:0,trades:0};m.pnl+=pnl;m.trades++;daily.set(mk,m);
   } else {
    // Unknown lot assignment: remove affected known basis conservatively and do not recognize P&L.
    const previousTotal=u+forAsset(tr.asset).reduce((n,x)=>n+x.qty,0);
    for(const x of forAsset(tr.asset)){x.qty=0;x.cost=0;}
    unknown.set(tr.asset,Math.max(0,previousTotal-amount));r.unknownQty+=amount;
   }
  }
 }
 // Select the maximum later observed execution within each pair without
 // rescanning every prior sell for every single receipt. Preserve chain
 // chronology and strictly later timestamps, even if blockTime is irregular.
 const byQuote=new Map<string,Fumble>();
 const consider=(old:Trade,later:Trade)=>{
  if(old.side!=="sell"||later.time<=old.time||later.price<=old.price)return;
  const value=(later.price-old.price)*qty(old.assetAmount,old.assetDecimals),prev=byQuote.get(old.quote);
  if(Number.isFinite(value)&&(!prev||value>prev.value))byQuote.set(old.quote,{asset:old.asset,quote:old.quote,value,time:old.time,laterTime:later.time});
 };
 for(const trades of tradesByPair.values()){
  const monotone=trades.every((t,i)=>i===0||t.time>=trades[i-1].time);
  if(!monotone){for(let i=0;i<trades.length;i++)if(trades[i].side==="sell")for(let j=i+1;j<trades.length;j++)consider(trades[i],trades[j]);continue;}
  let best:Trade|undefined,i=trades.length-1;
  while(i>=0){const time=trades[i].time;let j=i;while(j>=0&&trades[j].time===time)j--;
   if(best)for(let k=i;k>j;k--)consider(trades[k],best);
   for(let k=i;k>j;k--)if(!best||trades[k].price>=best.price)best=trades[k];
   i=j;
  }
 }
 s.worstFumbles=[...byQuote.values()];s.worstFumble=s.worstFumbles[0]??null;
 s.rows=[...basis.values()].map(r=>({...r,unknownQty:r.unknownQty+(unknown.get(r.asset)??0)}));s.replay=[...replay.values()];s.monthly=[...daily.values()];return s;
}

export type ScanProgress={source:string;discovered:number;loaded:number;missing:number;pages:number;accounts:number;orderUnknown:number;done:boolean;reason?:string;detail?:string;restored?:number};
type RpcResp<T>={id:number;result?:T;error?:{code:number;message:string;data?:{providers?:Array<{provider:string;status:number|string;rpcCode?:number;outcome?:string}>}}};
type Sig={signature:string;slot:number;blockTime:number|null;archiveAddress?:string};
export function validateHolosolEndpoint(endpoint:string){const u=new URL(endpoint);if(u.protocol!=="https:"||u.username||u.password||u.search||u.hash||!["holosol.xyz","rpc.holosol.xyz"].includes(u.hostname)||!(u.pathname==="/"||u.pathname==="/rpc"||/^\/s\/[A-Za-z0-9_-]{8,128}$/.test(u.pathname)))throw Error("Enter a Holosol HTTPS RPC URL or existing prepaid session URL.");return u.href;}
export async function scanHistory(opts:{wallets:string[];rpc:string;apiKey?:string;pageSize:number;batchSize:number;maxTransactions:number;signal:AbortSignal;onProgress:(p:ScanProgress)=>void;onPartial?:(txs:TxAnalysis[])=>void;allowPublicFallback?:boolean;provider?:"holosol"|"owned"|"public";authKind?:"prepaid"|"fleet"}):Promise<{transactions:TxAnalysis[];progress:ScanProgress}>{
 const publicRpc=opts.provider==="public",ownedRpc=opts.provider==="owned";
 const rpc=ownedRpc?"/api/extraction-holosol-rpc":publicRpc?(typeof window!=="undefined" ? "/api/extraction-rpc" : "https://api.mainnet-beta.solana.com"):validateHolosolEndpoint(opts.rpc);if(opts.wallets.some(w=>!isValidPubkey(w)))throw Error("Invalid Solana public address.");
 const wallets=new Set(opts.wallets);let id=1,throttleEpoch=0;
 const req=async(body:unknown):Promise<unknown>=>{
  for(let attempt=0;;attempt++){
   const r=await fetch(rpc,{method:"POST",headers:{"content-type":"application/json",...(ownedRpc?{"x-extraction-accept-cached-parsed":"1"}:{}),...(!publicRpc&&!ownedRpc&&opts.apiKey?(opts.authKind==="fleet"?{"x-api-key":opts.apiKey}:opts.apiKey.startsWith("hs_")?{authorization:"Bearer "+opts.apiKey}:{"x-holosol-session":opts.apiKey}):{})},body:JSON.stringify(body),signal:opts.signal,referrerPolicy:"no-referrer",cache:"no-store",redirect:"error"});
   if((publicRpc||ownedRpc)&&r.status===429){throttleEpoch++;const wait=Math.max(1000,(Number(r.headers.get("retry-after"))||2)*1000);progress.detail="Upstream busy; retrying after "+Math.ceil(wait/1000)+"s. Existing receipts retained.";update();await new Promise<void>((resolve,reject)=>{const t=setTimeout(()=>{opts.signal.removeEventListener("abort",abort);resolve();},wait);const abort=()=>{clearTimeout(t);reject(new Error("Stopped"));};opts.signal.addEventListener("abort",abort,{once:true});if(opts.signal.aborted)abort();});continue;}
   // A transport-size rejection is not a data limit: split only the rejected batch.
   if((r.status===413||ownedRpc&&(r.status===502||r.status===504))&&Array.isArray(body)&&body.length>1){throttleEpoch++;progress.detail="Upstream transport limit; subdividing the affected receipt batch.";update();const half=Math.ceil(body.length/2);const left=await req(body.slice(0,half)),right=await req(body.slice(half));return [...(Array.isArray(left)?left:[left]),...(Array.isArray(right)?right:[right])];}
   if(ownedRpc&&(r.status===502||r.status===504)&&!Array.isArray(body)&&body&&typeof body==="object"&&"id" in body&&"method" in body&&body.method==="getTransaction"){return {jsonrpc:"2.0",id:body.id,error:{code:-32005,message:"Transaction temporarily unavailable; will retry missing receipt"}};}
   if(r.status===402)throw Error("Holosol credits required. Use an existing funded URL/key; no purchase was made.");if(!r.ok)throw Error((publicRpc?"Public fallback HTTP ":ownedRpc?"Owned Holosol proxy HTTP ":"Holosol HTTP ")+r.status);
   const v=await r.json();if(v?.error?.code===-32042)throw Error("Holosol credits required. No payment was initiated.");return v;
  }
 };
 const call=async<T>(method:string,params:unknown[]):Promise<T>=>{
  try{const v=await req({jsonrpc:"2.0",id:id++,method,params}) as RpcResp<T>;
   if(v.error){const safe=publicRpc&&Array.isArray(v.error.data?.providers)?v.error.data.providers.map(p=>p.provider+" "+p.status+(p.rpcCode!==undefined?" RPC "+p.rpcCode:"")+(p.outcome?" "+p.outcome:"")).join("; "):"";
    throw Error((publicRpc?"Public mainnet":"Holosol")+" "+method+": RPC code "+v.error.code+(safe?" ("+safe+")":""));}
   if(v.result===undefined)throw Error("Missing "+method+" result");return v.result;
  }catch(e){
   if(!ownedRpc||opts.signal.aborted||!/HTTP (413|502|504)|RPC code -32006/.test(String(e)))throw e;
   if(method==="getSignaturesForAddress"){
    const cfg=params[1] as {limit:number;before?:string;commitment:string};if(cfg.limit<=1)throw e;
    const half=Math.ceil(cfg.limit/2),first=await call<Sig[]>(method,[params[0],{...cfg,limit:half}]);
    if(!first.length)return first as T;
    const remaining=cfg.limit-first.length,cursor=first.at(-1)!.signature;if(cursor===cfg.before)throw Error("RPC pagination did not advance.");
    if(remaining<=0)return first as T;
    const rest=await call<Sig[]>(method,[params[0],{...cfg,limit:remaining,before:cursor}]);
    return [...new Map([...first,...rest].map(x=>[x.signature,x])).values()] as T;
   }
   if(method==="getMultipleAccounts"&&Array.isArray(params[0])&&params[0].length>1){const keys=params[0],half=Math.ceil(keys.length/2);const left=await call<{value:unknown[];context:unknown}>(method,[keys.slice(0,half),params[1]]),right=await call<{value:unknown[];context:unknown}>(method,[keys.slice(half),params[1]]);return {context:right.context,value:[...left.value,...right.value]} as T;}
   throw e;
  }
 };
 const sigs=new Map<string,Sig>(), transactions:TxAnalysis[]=[];const progress:ScanProgress={source:publicRpc?"Solana public RPC (fallback via wallet)":ownedRpc?"Owned Holosol RPC · server cache":"Holosol RPC",discovered:0,loaded:0,missing:0,pages:0,accounts:0,orderUnknown:0,done:false};
 const update=()=>opts.onProgress({...progress});
 const max=opts.maxTransactions;const pageSize=publicRpc?Math.min(opts.pageSize,1000):opts.pageSize,batchSize=publicRpc?Math.min(opts.batchSize,5):opts.batchSize;let historyEnded=true, accountDiscoveryFailed=false;
 const scanAccounts=new Set(wallets), scanned=new Set<string>(), touched=new Set<string>(), cursors=new Map<string,string>(), loaded=new Set<string>();
 const attempted=new Set<string>(),retried=new Set<string>();
 const localScope=ownedRpc?receiptScope(wallets):null;
 const cachedCandidates=new Map<string,TxAnalysis>();
 const restoreTx=(tx:TxAnalysis)=>{if(loaded.has(tx.signature))return false;sigs.set(tx.signature,{signature:tx.signature,slot:tx.slot,blockTime:tx.time});loaded.add(tx.signature);attempted.add(tx.signature);transactions.push(tx);for(const a of tx.ownedAccounts)if(isValidPubkey(a))scanAccounts.add(a);return true;};
 const chainOrder=new Map<number,Map<string,number>>();const mintDecimals=new Map<string,number>(),triedMints=new Set<string>();
 const order=()=>transactions.sort((a,b)=>a.slot-b.slot||((chainOrder.get(a.slot)?.get(a.signature)??0)-(chainOrder.get(b.slot)?.get(b.signature)??0)));
 type ReceiptCall={jsonrpc:string;id:number;method:string;params:unknown[]};
 const consumeReceipts=async(calls:ReceiptCall[],responses:RpcResp<HistoryTx|null>[])=>{
   if(responses.some(r=>r.error?.code===-32042))throw Error("Holosol credits exhausted. No payment was initiated.");
   const inputById=new Map(calls.map(c=>[c.id,c]));
   responses=responses.map(r=>{if(r.error)return r;const c=inputById.get(r.id);const value=normalizeHistoryReceipt(r.result,String(c?.params[0]??""));const expected=ownedRpc?sigs.get(String(c?.params[0]??""))?.slot:undefined;return {...r,result:expected!==undefined&&value?.slot!==expected?null:value};});
   const byId=new Map(responses.map(r=>[r.id,r]));
   // Hydrate only missing known token-mint decimals, using Holosol's any-size ordered
   // getMultipleAccounts rather than a hardcoded Agave 100 limit.
   const missingMints=new Set<string>();
   for(const r of responses)if(r.result?.meta){
    for(const b of [...(r.result.meta.preTokenBalances??[]),...(r.result.meta.postTokenBalances??[])])mintDecimals.set(b.mint,b.uiTokenAmount.decimals);
    for(const i of instructionList(r.result)){const d=decodeInstruction(i);if(d)for(const [name,mint] of Object.entries(d.accounts))if(/mint/i.test(name)&&isValidPubkey(mint)&&!mintDecimals.has(mint)&&!triedMints.has(mint))missingMints.add(mint);}
   }
   const candidates=[...missingMints];const mintChunk=publicRpc?100:pageSize;
   for(let i=0;i<candidates.length;i+=mintChunk){const mints=candidates.slice(i,i+mintChunk);mints.forEach(m=>triedMints.add(m));try{
    const result=await call<{value:Array<{owner:string;data:[string,string]}|null>}>("getMultipleAccounts",[mints,{encoding:"base64",commitment:"finalized"}]);
    if(result?.value?.length!==mints.length)continue;
    result.value.forEach((a,j)=>{if(a&&(a.owner===TOKEN_PROGRAM_ID||a.owner===TOKEN_2022_PROGRAM_ID)){try{const d=decodeBase64(a.data[0]);if(d.length>=82&&d[45]===1)mintDecimals.set(mints[j],d[44]);}catch{}}});
   }catch{/* Missing decimals stay unknown; exact fee quantities are never invented. */}}
   const newlyAnalyzed:TxAnalysis[]=[];
   for(const c of calls){const r=byId.get(c.id),sig=String(c.params[0]);attempted.add(sig);if(!loaded.has(sig)&&r?.result?.meta&&r.result.transaction?.signatures?.[0]===sig){loaded.add(sig);const tx=analyzeTx(r.result,wallets,mintDecimals);transactions.push(tx);newlyAnalyzed.push(tx);for(const a of tx.ownedAccounts)if(isValidPubkey(a))scanAccounts.add(a);progress.loaded++;}}

   progress.missing=sigs.size-loaded.size;update();opts.onPartial?.(order().slice());
   if(localScope&&newlyAnalyzed.length)await saveLocalReceipts(localScope,newlyAnalyzed);
 };
 const fetchEntries=async(entries:Sig[],encoding: "base64"|"jsonParsed"=ownedRpc?"base64":"jsonParsed")=>{
  if(!entries.length)return;
  // The upstream large JSON array is buffered before it becomes readable,
  // so one 10k stream can show no results for a long time. Use parallel
  // receipt-cache requests here; the unlimited history cursor loop remains.
  type Work={calls:{jsonrpc:string;id:number;method:string;params:unknown[]}[];responses:RpcResp<HistoryTx|null>[];epoch:number;elapsed:number;failure?:string;key:number};
  // Fallback per-receipt cache does two Cache API operations per item.
  // Cloudflare Workers Paid permits 1000 shared cache/subrequest calls per
  // invocation. Leave the upstream read itself room; this is transport-only.
  const fallbackBatch=ownedRpc?Math.min(batchSize,Math.floor(1000/(3+2/100))-1):batchSize;
  // Adapt individual request sizes from observed latency instead of assuming
  // that the biggest physically allowable batch is the fastest cold request.
  // Provider-native batches avoid >100-request per-item HTTP fanout; eight concurrent requests previously delivered 1024
  // in <19s. Warm batches grow; slow or throttled batches shrink.
  let windowSize=ownedRpc?Math.min(fallbackBatch,100):fallbackBatch;
  const transportMax=(size:number)=>ownedRpc?Math.max(1,Math.floor(8000/(Math.max(1,size)*4))):1;
  let target=ownedRpc?Math.min(8,transportMax(windowSize)):1,nextOffset=0,keyCounter=0,observedThrottle=throttleEpoch;
  const active=new Map<number,{promise:Promise<Work>;size:number}>();
  const launch=(part:Sig[])=>{
   const key=keyCounter++,calls=part.map(x=>({jsonrpc:"2.0",id:id++,method:"getTransaction",params:[x.signature,{encoding,commitment:"finalized",maxSupportedTransactionVersion:1,...(ownedRpc&&encoding==="base64"&&Number.isSafeInteger(x.slot)&&x.slot>=0&&x.archiveAddress&&isValidPubkey(x.archiveAddress)?{archiveSlotHint:x.slot,archiveAddressHint:x.archiveAddress}:{})}]}));
   const epoch=throttleEpoch,t0=performance.now();
   const promise=(async()=>{try{const res=await req(calls.length===1?calls[0]:calls);return{calls,responses:(Array.isArray(res)?res:[res]) as RpcResp<HistoryTx|null>[],epoch,elapsed:performance.now()-t0,key};}catch(e){return{calls,responses:[],epoch,elapsed:performance.now()-t0,key,failure:e instanceof Error?e.message:String(e)};}})();
   active.set(key,{promise,size:part.length});
  };
  while((nextOffset<entries.length||active.size)&&!opts.signal.aborted){
   let outstanding=[...active.values()].reduce((n,v)=>n+v.size,0);
   while(nextOffset<entries.length&&active.size<target){
    // Actual Worker admission envelope is 8k weighted units per peer.
    const available=ownedRpc?Math.floor(8000/4)-outstanding:windowSize;
    const size=Math.min(ownedRpc&&progress.loaded===0&&nextOffset<4?1:windowSize,available,entries.length-nextOffset);if(size<=0)break;
    const part=entries.slice(nextOffset,nextOffset+size);nextOffset+=size;outstanding+=size;launch(part);
   }
   if(!active.size)break;
   progress.detail="Fetching "+outstanding.toLocaleString()+" receipts across "+active.size+" concurrent requests; "+(entries.length-nextOffset).toLocaleString()+" queued in this page.";
   update();
   const work=await Promise.race([...active.values()].map(v=>v.promise));active.delete(work.key);
   const {calls,responses}=work;
   if(work.failure&&/credits required|credits exhausted|HTTP 40[123]|HTTP 503/.test(work.failure))throw Error(work.failure);
   if(opts.signal.aborted)break;
   await consumeReceipts(calls,responses);
   const validCount=calls.filter(c=>loaded.has(String(c.params[0]))).length;
   const constrained=work.failure||throttleEpoch!==observedThrottle||validCount<calls.length;
   if(ownedRpc){
    if(constrained){target=Math.max(1,Math.floor(target/2));windowSize=Math.max(1,Math.floor(windowSize/2));observedThrottle=throttleEpoch;}
    else if(work.elapsed>18000){windowSize=Math.max(1,Math.floor(windowSize*0.7));}
    else if(work.elapsed<3500){windowSize=Math.min(fallbackBatch,Math.max(windowSize+1,Math.floor(windowSize*1.5)));target=Math.min(transportMax(windowSize),target+1);}
    else {target=Math.min(transportMax(windowSize),target+1);}
    target=Math.min(target,transportMax(windowSize));
   }
  }
  progress.detail=undefined;update();
  // All outstanding promises handle their own rejections; AbortSignal stops
  // network work immediately when the user cancels.
 };

 try {
 if(localScope){
  progress.detail="Restoring verified local receipts, then checking current signatures.";update();
  const restored=await loadLocalReceipts(localScope);
  if(!opts.signal.aborted&&restored.length){
   if(max===0){
    for(const tx of restored)restoreTx(tx);
    progress.restored=loaded.size;progress.loaded=loaded.size;progress.discovered=sigs.size;progress.missing=0;update();opts.onPartial?.(order().slice());
   }else{
    // A bounded preview must match the newly discovered signature set; it
    // cannot silently select older cached receipts outside the preview.
    for(const tx of restored)cachedCandidates.set(tx.signature,tx);
   }
  }
 }
 // Current token accounts plus accounts discovered in historical transaction metadata (including closed
 // accounts). A fully orphaned closed token account never referenced by an owner tx remains unknowable.
 // Keep discovery of the next cursor in flight while reading/analyzing the
 // current page. The cursor is still advanced only after the preceding page
 // has actually returned; a single pending page bounds memory, not history.
 type PendingPage={wallet:string;before:string|undefined;limit:number;result:Promise<{rows:Sig[]}|{error:unknown}>};
 let pendingPage:PendingPage|undefined;
 // Start with a small real receipt page so a cold wallet can display results
 // while the next provider-sized cursor page is being retrieved. This is a
 // one-time streaming warm-up, not a cap on total history or later pages.
 const pageLimit=()=>{const remaining=max>0?Math.min(pageSize,max-sigs.size):pageSize;return ownedRpc&&progress.pages===0?Math.min(remaining,32):remaining;};
 const prefetch=(w:string,before:string|undefined,limit:number)=>{
  const result=call<Sig[]>("getSignaturesForAddress",[w,{limit,commitment:"finalized",...(before?{before}:{})}]).then(rows=>({rows}),error=>({error}));
  pendingPage={wallet:w,before,limit,result};
 };
 const first=[...scanAccounts].find(a=>!scanned.has(a));
 if(ownedRpc&&first&&pageLimit()>0&&!opts.signal.aborted)prefetch(first,undefined,pageLimit());
 const discoverAccounts=async()=>{
  for(const w of wallets)for(const programId of [TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID]){
   if(opts.signal.aborted)return;
   try {const accounts=await call<{value:{pubkey:string}[]}>("getTokenAccountsByOwner",[w,{programId},{encoding:"base64",commitment:"finalized"}]);for(const a of accounts.value??[])if(isValidPubkey(a.pubkey))scanAccounts.add(a.pubkey);}
   catch(e){if(String(e).includes("credits"))throw e;accountDiscoveryFailed=true;}
  }
 };
 // The owner's first signature page no longer waits on the two separate
 // token program lookups. Join discovery before deciding history is complete.
 const discovery=discoverAccounts().then(()=>({ok:true as const}),error=>({ok:false as const,error}));
 const finishDiscovery=async()=>{const r=await discovery;if(!r.ok)throw r.error;};
 if(!ownedRpc)await finishDiscovery();
 do {
 while([...scanAccounts].some(a=>!scanned.has(a))&&!opts.signal.aborted){
  // One signature page per iteration: analyze and publish newly discovered
  // transactions before advancing to older pages or other token accounts.
  const w=[...scanAccounts].find(a=>!scanned.has(a))!;
  if(max>0&&sigs.size>=max){historyEnded=false;break;}
  const before=cursors.get(w);
  progress.detail=ownedRpc&&progress.pages===0?"Fetching the first recent receipts; full history follows.":"Discovering next signature page.";update();
  const requestedLimit=pageLimit();let page:Sig[];
  if(pendingPage&&pendingPage.wallet===w&&pendingPage.before===before&&pendingPage.limit===requestedLimit){
   const ready=await pendingPage.result;pendingPage=undefined;if("error" in ready)throw ready.error;page=ready.rows;
  }else{
   pendingPage=undefined;page=await call<Sig[]>("getSignaturesForAddress",[w,{limit:requestedLimit,commitment:"finalized",...(before?{before}:{})}]);
  }
  touched.add(w);progress.accounts=touched.size;progress.pages++;
  let restoredThisPage=0;
  for(const r of page)if(typeof r.signature==="string"){
   const previous=sigs.get(r.signature);
   if(ownedRpc&&previous&&previous.slot!==r.slot)throw Error("RPC returned conflicting finalized slots for one signature.");
   sigs.set(r.signature,{...r,archiveAddress:w});
   const cached=cachedCandidates.get(r.signature);if(cached&&cached.slot===r.slot&&restoreTx(cached)){restoredThisPage++;cachedCandidates.delete(r.signature);}
  }
  if(restoredThisPage){progress.restored=(progress.restored??0)+restoredThisPage;progress.loaded=loaded.size;}
  progress.discovered=sigs.size;progress.missing=sigs.size-loaded.size;update();if(restoredThisPage)opts.onPartial?.(order().slice());
  if(page.length===0)scanned.add(w);
  else {const last=page.at(-1)?.signature;if(!last||before===last)throw Error("RPC pagination did not advance.");cursors.set(w,last);}
  if(max>0&&sigs.size>=max)historyEnded=false;
  // Latest results first so partial coverage is immediately useful.
  const entries=[...sigs.values()].filter(s=>!attempted.has(s.signature)).sort((a,b)=>b.slot-a.slot);
  // Only a confirmed nonempty page produces the next cursor. Do not fetch
  // past an explicit transaction budget or speculate about another address.
  if(ownedRpc&&page.length>0&&historyEnded&&!opts.signal.aborted&&pageLimit()>0)prefetch(w,cursors.get(w),pageLimit());
  await fetchEntries(entries);
  if(!historyEnded)break;
 }
 await finishDiscovery();
 // Retry only missing receipts, never replay already successful responses. A
 // recovered receipt may discover another token account; enumerate its pages.
 const retry=[...sigs.values()].filter(x=>!loaded.has(x.signature)&&!retried.has(x.signature));
 retry.forEach(x=>retried.add(x.signature));if(retry.length&&!opts.signal.aborted)await fetchEntries(retry,"jsonParsed");
 }while(historyEnded&&!opts.signal.aborted&&[...scanAccounts].some(a=>!scanned.has(a)));
 progress.missing=sigs.size-loaded.size;
 // A multi-address history cannot resolve intra-slot chronology from signature pages alone.
 // Obtain actual block-signature ordering; if archival metadata is unavailable, don't mark those
 // trades as precise or use them for basis/replay.
 progress.detail="Resolving actual block order for trades in the same slot.";update();
 const relevant=(t:TxAnalysis)=>!t.failed&&(!!t.trade||t.replayLegs.length>0||t.deltas.some(d=>!QUOTES.has(d.mint))||t.openingBalances.some(d=>!QUOTES.has(d.mint)));
 const counts=new Map<number,number>();for(const t of transactions)if(relevant(t))counts.set(t.slot,(counts.get(t.slot)??0)+1);
 for(const [slot,count] of counts)if(count>1){
  if(opts.signal.aborted)break;
  try {const b=await call<{signatures?:string[]}|null>("getBlock",[slot,{commitment:"finalized",transactionDetails:"signatures",rewards:false,maxSupportedTransactionVersion:1}]);if(!b?.signatures)throw Error("No block ordering");const map=new Map(b.signatures.map((x,i)=>[x,i]));if(transactions.filter(t=>t.slot===slot).some(t=>!map.has(t.signature)))throw Error("Incomplete ordering");chainOrder.set(slot,map);}
  catch{progress.orderUnknown+=count;for(const t of transactions)if(t.slot===slot){t.trade=null;t.replayLegs=[];t.ambiguous=true;}}
 }
 order();
 progress.detail=undefined;
 progress.done=!opts.signal.aborted&&historyEnded&&!accountDiscoveryFailed&&progress.missing===0&&progress.loaded===progress.discovered&&progress.orderUnknown===0;
 progress.reason=opts.signal.aborted?"Stopped":!historyEnded?"User-selected transaction budget reached":accountDiscoveryFailed?"Some token-account discovery unavailable":progress.missing?"Some transactions unavailable":progress.orderUnknown?"Some same-slot trades have unavailable ordering":undefined;
 }catch(e){progress.reason=opts.signal.aborted?"Stopped":e instanceof Error?e.message:"RPC failed";}
 if(!publicRpc&&!ownedRpc&&opts.allowPublicFallback&&!opts.apiKey&&new URL(rpc).pathname==="/rpc"&&!opts.signal.aborted&&progress.loaded===0&&(/credits required|Failed to fetch|Holosol HTTP (402|403)|NetworkError|fetch failed/i.test(progress.reason??""))){
  return scanHistory({...opts,provider:"public",allowPublicFallback:false});
 }
 update();return{transactions,progress};
}
export const quoteLabel=(mint:string)=>mint===SOL_MINT?"SOL":mint===USDC_MINT?"USDC":mint===USDT_MINT?"USDT":mint.slice(0,6)+"…"+mint.slice(-4);
