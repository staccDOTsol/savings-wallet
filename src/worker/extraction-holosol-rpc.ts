import {decodeBase64,encodeBase58} from "../core/codec.ts";
import {validateExtractionRpc,readBounded,cacheKey,withoutArchiveHints,type ExtractionRpcCall as Call} from './extraction-rpc.ts';
// Dedicated wallet-owned secret, not a public session. Fixed official Holosol
// machine-client endpoint and documented X-API-Key auth. Never forward caller
// headers, query strings, payment signatures or arbitrary URLs.
const ENDPOINT='https://rpc.holosol.xyz/rpc';
const EDGE_ENDPOINT='https://holosol.xyz/';
const MAX_BODY=8*1024*1024; // protect Workers' 128 MiB isolate memory (not RPC method quota)
const MAX_RESPONSE=24*1024*1024;
const DEADLINE_MS=55_000;
type RpcError={code:number;message:string};
type Result={jsonrpc:'2.0';id:number;result?:unknown;error?:RpcError};
const object=(x:unknown):x is Record<string,any>=>!!x&&typeof x==='object'&&!Array.isArray(x);
const error=(id:number,code:number,message:string):Result=>({jsonrpc:'2.0',id,error:{code,message}});
const reply=(body:unknown,status=200,extra:Record<string,string>={})=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer','x-extraction-provider':'holosol-owner-cache',...extra}});
const positive=(x:unknown)=>Number.isSafeInteger(x)&&Number(x)>0;
const cacheTTL=(c:Call)=>c.method==='getTransaction'||c.method==='getBlock'?86400*30:c.method==='getSignaturesForAddress'?(object(c.params[1])&&c.params[1].before?86400:20):60;
function work(c:Call):number {switch(c.method){case 'getSignaturesForAddress':return Math.ceil(Number((c.params[1] as any).limit)/1000)*3;case 'getMultipleAccounts':return Math.ceil((c.params[0] as any[]).length/10)+1;case 'getBlock':return 20;case 'getTokenAccountsByOwner':return 15;default:return 4;}}
// Approximate per-isolate concurrent weighted occupancy, not a monthly quota.
// Requests that do not fit a physically bounded processing window are asked to
// retry/split; no cap on total paginated wallet history, and no new paid service.
let inFlight=0;
const peerFlight=new Map<string,number>();
const GLOBAL_WORK=15000, PEER_WORK=8000;
const admissionWindows=new Map<string,{start:number;spent:number}>();
function admitMisses(peer:string,cost:number):boolean {const now=Date.now();for(const [k,v] of admissionWindows)if(now-v.start>=10000)admissionWindows.delete(k);if(admissionWindows.size>4096&&!admissionWindows.has(peer))return false;const global=admissionWindows.get('global')??{start:now,spent:0},local=admissionWindows.get(peer)??{start:now,spent:0};if(global.spent+cost>GLOBAL_WORK||local.spent+cost>PEER_WORK)return false;global.spent+=cost;local.spent+=cost;admissionWindows.set('global',global);admissionWindows.set(peer,local);return true;}
function enter(peer:string,w:number):()=>void {const p=peerFlight.get(peer)??0;if(w>PEER_WORK)throw new Error('Request exceeds worker processing envelope; split into smaller pages or batches. Total history is not capped.');if(inFlight+w>GLOBAL_WORK||p+w>PEER_WORK)throw new Error('Busy');inFlight+=w;peerFlight.set(peer,p+w);return()=>{inFlight-=w;const left=(peerFlight.get(peer)??w)-w;if(left<=0)peerFlight.delete(peer);else peerFlight.set(peer,left);};}
export function validHolosolExtractionResult(c:Call,value:unknown):boolean {switch(c.method){case 'getSignaturesForAddress':return Array.isArray(value)&&value.every(v=>object(v)&&typeof v.signature==='string'&&Number.isSafeInteger(v.slot));case 'getTransaction':{
 if(!object(value)||!object(value.meta))return false;
 const expected=(c.params[1] as any).archiveSlotHint;if(expected!==undefined&&(!Number.isSafeInteger(value.slot)||value.slot!==expected))return false;
 if(object(value.transaction)&&Array.isArray(value.transaction.signatures))return value.transaction.signatures[0]===c.params[0];
 if(!Array.isArray(value.transaction)||value.transaction[1]!=="base64"||typeof value.transaction[0]!=="string")return false;
 const m=value.meta;
 if(!Array.isArray(m.preBalances)||!Array.isArray(m.postBalances)||!Array.isArray(m.preTokenBalances)||!Array.isArray(m.postTokenBalances)||!Object.hasOwn(m,"innerInstructions")||!Object.hasOwn(m,"logMessages"))return false;
 try{const wire=decodeBase64(value.transaction[0]);let off=1;
 if(wire[0]===0x81){const n=wire[1];if(!n||wire.length<64*n+42)return false;off=wire.length-n*64;}
 else {let n=wire[0]&127,shift=7;while(wire[off-1]&128){if(off>=3||off>=wire.length)return false;n|=(wire[off]&127)<<shift;shift+=7;off++;}if(!n||off+n*64>=wire.length)return false;}
 return encodeBase58(wire.slice(off,off+64))===c.params[0];}catch{return false;}
 }case 'getBlock':return object(value)&&Array.isArray(value.signatures);case 'getMultipleAccounts':return object(value)&&Array.isArray(value.value)&&value.value.length===(c.params[0] as unknown[]).length;case 'getTokenAccountsByOwner':return object(value)&&Array.isArray(value.value);default:return false;}}
async function upstream(calls:Call[],key:string,signal:AbortSignal):Promise<Map<number,Result>> {
 const large=calls.some(c=>c.method==='getSignaturesForAddress'&&Number((c.params[1] as any).limit)>1000||c.method==='getMultipleAccounts'&&(c.params[0] as any[]).length>100);
 const options={method:'POST',headers:{'content-type':'application/json','accept':'application/json','x-api-key':key,'user-agent':'Savings-Wallet/Extraction-Party'},body:JSON.stringify(calls.length===1?calls[0]:calls),signal,redirect:'manual' as const};
 let r:Response;
 // The edge root actually supports 10k signatures with owner auth. The
 // documented machine alias can hit a native 1000 cap, so reserve it for
 // small requests or explicit edge transport failures (same entitlement).
 {const edge=new AbortController();const abort=()=>edge.abort();signal.addEventListener('abort',abort,{once:true});
  // Holosol's own heavy/archive native batch route allows 45s. Do not
  // prematurely abort at 25s and launch duplicate archival work.
  const timer=setTimeout(abort,calls.some(c=>c.method==='getTransaction')?47_000:25_000);
  try{r=await fetch(EDGE_ENDPOINT,{...options,signal:edge.signal});if(r.status===403||r.status>=500){await r.body?.cancel();r=await fetch(ENDPOINT,options);}}
  catch(e){if(signal.aborted||edge.signal.aborted&&calls.some(c=>c.method==='getTransaction'))throw e;r=await fetch(ENDPOINT,options);}
  finally{clearTimeout(timer);signal.removeEventListener('abort',abort);}
 }
 if(!r.ok)throw new Error(r.status===401||r.status===403?'Holosol owner credential rejected':r.status===402?'Holosol credit required; no payment made':r.status===429?'Holosol upstream busy':'Holosol upstream HTTP '+r.status);
 const parsed=JSON.parse(await readBounded(r.body,MAX_RESPONSE));const arr=Array.isArray(parsed)?parsed:[parsed];const result=new Map<number,Result>();const expected=new Set(calls.map(c=>c.id));
 for(const x of arr)if(object(x)&&x.jsonrpc==='2.0'&&positive(x.id)&&!result.has(x.id)&&expected.has(x.id)){if(object(x.error)){const code=Number.isSafeInteger(x.error.code)?x.error.code:-32005;const message=typeof x.error.message==='string'&&/^Invalid limit; max 1000$/i.test(x.error.message)?'Invalid limit; max 1000':typeof x.error.message==='string'&&/too many inputs|max(?:imum)? (?:of )?100 accounts|maximum number of accounts/i.test(x.error.message)?'Account request limit':`Holosol RPC ${code}`;result.set(x.id,error(x.id,code,message));}else if(Object.hasOwn(x,'result'))result.set(x.id,{jsonrpc:'2.0',id:x.id,result:x.result});}
 return result;
}
// Current internal fleet route returns the native <=1000 signatures and <=100
// accounts limit on oversized calls despite published any-size billing docs.
// Retry exactly those read-only methods in ordered chunks, with before cursor,
// deduplication, and a true empty terminal page. Never silently truncate.
async function recoverLarge(call:Call,first:Result,key:string,signal:AbortSignal):Promise<Result> {
 if(first.error?.code!==-32602)return first;
 // An older gateway/leaf may reject an unknown optional hint. Retry the same
 // authorized read without hints only on explicit invalid parameters; outer
 // validation still uses the original signature+slot. Do not replay transport,
 // billing, access, or rate-limit failures.
 if(call.method==='getTransaction'&&(call.params[1] as any).archiveSlotHint!==undefined){const plain=withoutArchiveHints(call);return (await upstream([plain],key,signal)).get(call.id)??error(call.id,-32005,'Holosol omitted unhinted result');}
 if(call.method==='getSignaturesForAddress'&&first.error.message==='Invalid limit; max 1000'&&Number((call.params[1] as any).limit)>1000){
  const cfg=call.params[1] as Record<string,unknown>,limit=Number(cfg.limit),rows:any[]=[],seen=new Set<string>();let bytes=0;let cursor=cfg.before as string|undefined;
  while(rows.length<limit){const part:Call={...call,params:[call.params[0],{...cfg,limit:Math.min(1000,limit-rows.length),...(cursor?{before:cursor}:{})}]};const r=(await upstream([part],key,signal)).get(call.id);if(!r||r.error)return r??error(call.id,-32005,'Holosol signature page missing');if(!validHolosolExtractionResult(part,r.result))return error(call.id,-32005,'Holosol signature page malformed');const page=r.result as any[];if(!page.length)break;for(const x of page)if(!seen.has(x.signature)){seen.add(x.signature);bytes+=JSON.stringify(x).length;if(bytes>MAX_RESPONSE)return error(call.id,-32006,'Holosol response exceeds Worker byte envelope; split page');rows.push(x);}const next=page.at(-1)?.signature;if(!next||next===cursor)return error(call.id,-32005,'Holosol cursor failed to advance');cursor=next;}
  return{jsonrpc:'2.0',id:call.id,result:rows};
 }
 if(call.method==='getMultipleAccounts'&&(call.params[0] as unknown[]).length>100){const keys=call.params[0] as unknown[],vals:unknown[]=[];let bytes=0;let lastContext:unknown;for(let i=0;i<keys.length;i+=100){const part:Call={...call,params:[keys.slice(i,i+100),call.params[1]]};const r=(await upstream([part],key,signal)).get(call.id);if(!r||r.error)return r??error(call.id,-32005,'Holosol account page missing');if(!validHolosolExtractionResult(part,r.result))return error(call.id,-32005,'Holosol account page malformed');const v=r.result as {context:unknown;value:unknown[]};bytes+=JSON.stringify(v.value).length;if(bytes>MAX_RESPONSE)return error(call.id,-32006,'Holosol response exceeds Worker byte envelope; split account request');vals.push(...v.value);lastContext=v.context;}return{jsonrpc:'2.0',id:call.id,result:{context:lastContext,value:vals}};}
 return first;
}
export async function handleHolosolExtractionRpc(request:Request,apiKey?:string,ctx?:{waitUntil(p:Promise<unknown>):void}):Promise<Response>{
 const origin=new URL(request.url).origin;
 if(request.method!=='POST')return reply({error:'Read-only JSON-RPC POST required'},405,{allow:'POST'});
 if(request.headers.get('origin')&&request.headers.get('origin')!==origin||request.headers.get('sec-fetch-site')==='cross-site')return reply({error:'Same-origin wallet request required'},403);
 if(!/^application\/json(?:;|$)/i.test(request.headers.get('content-type')??''))return reply({error:'JSON required'},415);
 if(!apiKey?.trim())return reply({error:'Holosol owner read credential is not configured'},503);
 if(Number(request.headers.get('content-length')??0)>MAX_BODY)return reply({error:'Request exceeds Worker byte envelope; split the request'},413);
 let raw:unknown;try{raw=JSON.parse(await readBounded(request.body,MAX_BODY));}catch{return reply({error:'Invalid or oversized JSON'},400);}
 const batch=Array.isArray(raw),list=Array.isArray(raw)?raw:[raw];if(!list.length)return reply({error:'Empty RPC batch'},400);
 const calls=list.map(x=>validateExtractionRpc(x,true));if(calls.some(c=>!c))return reply({error:'Unsupported method/address or parameters. Only five finalized read methods are allowed.'},400);
 const valid=calls as Call[];if(new Set(valid.map(c=>c.id)).size!==valid.length)return reply({error:'Duplicate RPC id'},400);
 let release=()=>{};const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),DEADLINE_MS);const peer=request.headers.get('cf-connecting-ip')??'unknown';
 try{
  const estimatedBytes=valid.reduce((sum,c)=>sum+(c.method==='getSignaturesForAddress'?Number((c.params[1] as any).limit)*256:c.method==='getMultipleAccounts'?(c.params[0] as any[]).length*256:0),0);if(estimatedBytes>MAX_RESPONSE)return reply({error:'Requested output exceeds Worker byte envelope; split pages. Total history is not capped.'},413);
  const w=valid.reduce((sum,c)=>sum+work(c),0);try{release=enter(peer,w);}catch(e){return reply({error:e instanceof Error?e.message:'Worker busy'},e instanceof Error&&e.message==='Busy'?429:413,{'retry-after':'2'});}
  const cache=(globalThis.caches as unknown as {default?:Cache}|undefined)?.default;const found=new Map<number,Result>(),misses:Call[]=[];const keys=new Map<number,Request>(); const cacheWrites:Array<{key:Request;encoded:string;ttl:number}>=[];
  // Cache by method+normalized parameters, independently from public fallback;
  // avoid one upstream request per hit. Bounded groups protect cache I/O.
  for(let i=0;i<valid.length;i+=16)await Promise.all(valid.slice(i,i+16).map(async c=>{const ck=await cacheKey(c,origin,'__extraction_holosol_cache_v1');keys.set(c.id,ck);if(cache)try{const hit=await cache.match(ck);if(hit){const v=await hit.json();if(validHolosolExtractionResult(c,v)){found.set(c.id,{jsonrpc:'2.0',id:c.id,result:v});return;}}
 if(c.method==='getTransaction'&&(c.params[1] as any).encoding==='base64'&&request.headers.get('x-extraction-accept-cached-parsed')==='1'){
  const parsed={...c,params:[c.params[0],{...(c.params[1] as any),encoding:'jsonParsed'}]};
  const old=await cache.match(await cacheKey(parsed,origin,'__extraction_holosol_cache_v1'));
  if(old){const v=await old.json();if(validHolosolExtractionResult(parsed,v)){found.set(c.id,{jsonrpc:'2.0',id:c.id,result:v});return;}}
 }
 }catch{}misses.push(c);}));
  let upstreamHits=0;if(misses.length){if(!admitMisses(peer,misses.reduce((sum,c)=>sum+work(c),0)))return reply({error:'Holosol wallet cache is busy; retry the same page shortly. Total history is not capped.'},429,{'retry-after':'2'});// Holosol x402.ts native path switches to per-item HTTP fan-out above
  // 100 calls. Keep *cold transaction misses* on native batch transport
  // and merge independent results, not a whole-page success/fail gate.
  // This is a provider transport characteristic, not a wallet-history quota.
  const groups:Call[][]=[];const txMisses=misses.filter(c=>c.method==='getTransaction'),other=misses.filter(c=>c.method!=='getTransaction');
  if(other.length)groups.push(other);
  for(let i=0;i<txMisses.length;i+=100)groups.push(txMisses.slice(i,i+100));
  const outcomes=await Promise.allSettled(groups.map(g=>upstream(g,apiKey,controller.signal)));
  const r=new Map<number,Result>();for(let i=0;i<outcomes.length;i++){
   const outcome=outcomes[i];if(outcome.status==='fulfilled'){for(const [id,v] of outcome.value)r.set(id,v);}
   else if(groups[i].every(c=>c.method==='getTransaction')&&!/credential rejected|credit required/.test(String(outcome.reason))){for(const c of groups[i])r.set(c.id,error(c.id,-32019,'Archived receipt not yet available; retry missing receipt'));}
   else throw outcome.reason;
  }
  upstreamHits=misses.length;for(const c of misses){let v=r.get(c.id)??error(c.id,-32005,'Holosol omitted result');if(v.error)v=await recoverLarge(c,v,apiKey,controller.signal);if(!v.error&&!validHolosolExtractionResult(c,v.result))v=error(c.id,-32019,'Holosol result absent/malformed; coverage unknown');found.set(c.id,v);if(!v.error&&cache){const encoded=JSON.stringify(v.result);if(encoded.length<8*1024*1024)cacheWrites.push({key:keys.get(c.id)!,encoded,ttl:cacheTTL(c)});}}}
  if(cache&&cacheWrites.length){const store=async()=>{for(let i=0;i<cacheWrites.length;i+=8)await Promise.allSettled(cacheWrites.slice(i,i+8).map(w=>cache.put(w.key,new Response(w.encoded,{headers:{'content-type':'application/json','cache-control':'public, max-age='+w.ttl}}))));};if(ctx)ctx.waitUntil(store());else await store();}
  const ordered=valid.map(c=>found.get(c.id)??error(c.id,-32005,'Holosol omitted result'));const encoded=JSON.stringify(batch?ordered:ordered[0]);if(new TextEncoder().encode(encoded).length>MAX_RESPONSE)return reply({error:'Response exceeds Worker byte envelope; split page or batch'},413);
  return new Response(encoded,{headers:{'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer','x-extraction-provider':'holosol-owner-cache','x-extraction-cache-hits':String(valid.length-upstreamHits),'x-extraction-upstream-reads':String(upstreamHits)}});
 }catch(e){const msg=controller.signal.aborted?'Holosol request deadline exceeded; retry smaller page or batch':e instanceof Error&&/^Holosol (?:owner credential rejected|credit required; no payment made|upstream busy|upstream HTTP \d+)$/.test(e.message)?e.message:'Holosol owner RPC unavailable; no payment made';return reply({error:msg},msg.includes('credential rejected')?503:msg.includes('credit required')?402:msg.includes('busy')?429:502);}
 finally{clearTimeout(timer);release();}
}
