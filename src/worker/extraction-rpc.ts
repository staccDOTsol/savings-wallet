import { decodeBase58, isValidPubkey, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID } from "../core/codec.ts";

// Intentionally separate from the metered Holosol RPC route. No session key,
// authorization header, payment, arbitrary host, simulation or write method.
// Pocket's Foundation portal is documented keyless public mainnet RPC:
// https://docs.pocket.network/developers/supported-chains/
// It is separate from the JUP/quote-only integration and its known owner-index
// limitations; provider errors fall through, never fabricate an empty history.
const PUBLIC_PROVIDERS = [
  {label:"pocket",url:"https://solana.api.pocket.network",reliableEmpty:false},
  {label:"solana-mainnet",url:"https://api.mainnet.solana.com",reliableEmpty:true},
  {label:"solana-mainnet-beta",url:"https://api.mainnet-beta.solana.com",reliableEmpty:true},
  {label:"publicnode",url:"https://solana-rpc.publicnode.com",reliableEmpty:false},
] as const;
const providerCooldown=new Map<string,number>();
type Attempt={provider:string;status:number|"network"|"cooldown"|"malformed";rpcCode?:number;outcome?:string};
const MAX_REQUEST_BYTES=64*1024;
const MAX_RESPONSE_BYTES=4*1024*1024;
const MAX_BATCH=5;
const windows=new Map<string,{start:number;used:number}>();
export type ExtractionRpcCall={jsonrpc:"2.0";id:number;method:string;params:unknown[]};
type Call=ExtractionRpcCall;
type Reply={jsonrpc:"2.0";id:number;result?:unknown;error?:{code:number;message:string;data?:{providers:Attempt[]}}};
const err=(id:number,code:number,message:string):Reply=>({jsonrpc:"2.0",id,error:{code,message}});
const json=(body:unknown,status=200,extra:Record<string,string>={})=>new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff","referrer-policy":"no-referrer",...extra}});
const obj=(x:unknown):x is Record<string,unknown>=>Boolean(x)&&typeof x==="object"&&!Array.isArray(x);
const id=(x:unknown):x is number=>typeof x==="number"&&Number.isSafeInteger(x)&&x>0;
const pub=(x:unknown):x is string=>typeof x==="string"&&isValidPubkey(x);
const sig=(s:unknown):s is string=>{try{return typeof s==="string"&&s.length>=64&&s.length<=88&&decodeBase58(s,64).length===64;}catch{return false;}};
const keysOnly=(x:Record<string,unknown>,ks:string[])=>Object.keys(x).every(k=>ks.includes(k));
const range=(x:unknown,min:number,max:number)=>typeof x==="number"&&Number.isSafeInteger(x)&&x>=min&&x<=max;
function normalize(raw:unknown,holosol=false):Call|null{
  if(!obj(raw)||raw.jsonrpc!=="2.0"||!id(raw.id)||typeof raw.method!=="string"||!Array.isArray(raw.params)||!keysOnly(raw,["jsonrpc","id","method","params"]))return null;
  const method=raw.method,p=raw.params,o=p[1];
  if(p.length!==2||!obj(o))return null;
  let params:unknown[];
  switch(method){
    case "getSignaturesForAddress":
      if(!pub(p[0])||!keysOnly(o,["limit","before","commitment"])||!range(o.limit,1,holosol?Number.MAX_SAFE_INTEGER:1000)||(o.before!==undefined&&!sig(o.before))||o.commitment!=="finalized")return null;
      params=[p[0],{limit:o.limit,commitment:"finalized",...(o.before?{before:o.before}:{})}];break;
    case "getTransaction":
      if(!sig(p[0])||!keysOnly(o,["encoding","commitment","maxSupportedTransactionVersion",...(holosol?["archiveSlotHint","archiveAddressHint"]:[])])||(o.encoding!=="jsonParsed"&&!(holosol&&o.encoding==="base64"))||o.commitment!=="finalized"||o.maxSupportedTransactionVersion!==1)return null;
      {const hinted=Object.hasOwn(o,"archiveSlotHint")||Object.hasOwn(o,"archiveAddressHint");
       if(hinted&&(!holosol||o.encoding!=="base64"||!range(o.archiveSlotHint,0,Number.MAX_SAFE_INTEGER)||!pub(o.archiveAddressHint)))return null;
       params=[p[0],{encoding:o.encoding,commitment:"finalized",maxSupportedTransactionVersion:1,...(hinted?{archiveSlotHint:o.archiveSlotHint,archiveAddressHint:o.archiveAddressHint}:{})}];}break;
    case "getBlock":
      if(!range(p[0],0,Number.MAX_SAFE_INTEGER)||!keysOnly(o,["commitment","transactionDetails","rewards","maxSupportedTransactionVersion"])||o.commitment!=="finalized"||o.transactionDetails!=="signatures"||o.rewards!==false||o.maxSupportedTransactionVersion!==1)return null;
      params=[p[0],{commitment:"finalized",transactionDetails:"signatures",rewards:false,maxSupportedTransactionVersion:1}];break;
    case "getMultipleAccounts":
      if(!Array.isArray(p[0])||p[0].length<1||(!holosol&&p[0].length>100)||!p[0].every(pub)||!keysOnly(o,["encoding","commitment"])||o.encoding!=="base64"||o.commitment!=="finalized")return null;
      params=[p[0],{encoding:"base64",commitment:"finalized"}];break;
    case "getTokenAccountsByOwner":
      // This method uses three positional parameters; handled below.
      return null;
    default:return null;
  }
  return {jsonrpc:"2.0",id:raw.id,method,params};
}
export function validateExtractionRpc(raw:unknown,holosol=false):Call|null{
  if(obj(raw)&&raw.method==="getTokenAccountsByOwner"&&raw.jsonrpc==="2.0"&&id(raw.id)&&keysOnly(raw,["jsonrpc","id","method","params"])&&Array.isArray(raw.params)&&raw.params.length===3){
    const [owner,filter,config]=raw.params;
    if(!pub(owner)||!obj(filter)||!keysOnly(filter,["programId"])||![TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID].includes(String(filter.programId))||!obj(config)||!keysOnly(config,["encoding","commitment"])||config.encoding!=="base64"||config.commitment!=="finalized")return null;
    return{jsonrpc:"2.0",id:raw.id,method:"getTokenAccountsByOwner",params:[owner,{programId:filter.programId},{encoding:"base64",commitment:"finalized"}]};
  }
  return normalize(raw,holosol);
}
export async function readBounded(stream:ReadableStream<Uint8Array>|null,max:number):Promise<string>{
 if(!stream)throw new Error("Empty body");
 const reader=stream.getReader(),decoder=new TextDecoder();let len=0,body="";
 try{while(true){const x=await reader.read();if(x.done)break;len+=x.value.byteLength;if(len>max){await reader.cancel();throw new Error("Body cap exceeded");}body+=decoder.decode(x.value,{stream:true});}return body+decoder.decode();}
 finally{reader.releaseLock();}
}
function rate(ip:string,n:number):boolean{
 const now=Date.now();let old=windows.get(ip);
 if(!old||now-old.start>=10000){old={start:now,used:0};windows.set(ip,old);}
 if(windows.size>2048)for(const [k,v] of windows){if(now-v.start>=10000||windows.size>2048)windows.delete(k);else break;}
 if(old.used+n>48)return false;old.used+=n;return true;
}
// Hints affect routing, not the immutable receipt identity. Cache hits are still
// validated against the original caller's signature and expected slot.
export function withoutArchiveHints(call:Call):Call{
 if(call.method!=="getTransaction"||!obj(call.params[1]))return call;
 const {archiveSlotHint:_,archiveAddressHint:__,...cfg}=call.params[1];
 return {...call,params:[call.params[0],cfg]};
}
export async function cacheKey(call:Call,origin:string,namespace="__extraction_cache"):Promise<Request>{
 const data=new TextEncoder().encode(JSON.stringify([call.method,withoutArchiveHints(call).params]));
 const hash=new Uint8Array(await crypto.subtle.digest("SHA-256",data));
 const hex=Array.from(hash).map(n=>n.toString(16).padStart(2,"0")).join("");
 return new Request(origin+"/"+namespace+"/"+hex);
}
const cacheTTL=(method:string)=>method==="getTransaction"||method==="getBlock"?86400:method==="getSignaturesForAddress"?20:60;
async function lookup(call:Call,origin:string):Promise<Reply>{
 const cache=(globalThis.caches as unknown as {default?:Cache}|undefined)?.default;
 const ck=cache?await cacheKey(call,origin):null;
 if(cache&&ck){try{const existing=await cache.match(ck);if(existing){const value=await existing.json();return{jsonrpc:"2.0",id:call.id,result:value};}}catch{/* cache unavailable; proceed */}}
 const attempts:Attempt[]=[];
 let trustedEmpty:Reply|null=null;
 for(const endpoint of PUBLIC_PROVIDERS){
  if((providerCooldown.get(endpoint.label)??0)>Date.now()){attempts.push({provider:endpoint.label,status:"cooldown"});continue;}
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),6500);
  let stage="fetch";
  try{
   const r=await fetch(endpoint.url,{method:"POST",headers:{"content-type":"application/json","accept":"application/json"},body:JSON.stringify(call),signal:controller.signal,redirect:"manual"});
   if(!r.ok){
    attempts.push({provider:endpoint.label,status:r.status});
    // Respect provider rejection and rate limits. Don't repeatedly hit a
    // blocked origin; cooldown is per isolate and does not change credentials.
    if(r.status===403)providerCooldown.set(endpoint.label,Date.now()+300000);
    else if(r.status===429)providerCooldown.set(endpoint.label,Date.now()+Math.max(10000,(Number(r.headers.get("retry-after"))||10)*1000));
    continue;
   }
   stage="decode";
   const data:unknown=JSON.parse(await readBounded(r.body,MAX_RESPONSE_BYTES));
   if(!obj(data)||data.id!==call.id||data.jsonrpc!=="2.0"){attempts.push({provider:endpoint.label,status:"malformed"});continue;}
   if(obj(data.error)){attempts.push({provider:endpoint.label,status:r.status,rpcCode:Number.isSafeInteger(data.error.code)?Number(data.error.code):-32005});continue;}
   if(!Object.prototype.hasOwnProperty.call(data,"result")){attempts.push({provider:endpoint.label,status:"malformed"});continue;}
   const result=data.result;
   // Pocket/PublicNode demonstrably returned empty lists for recent history
   // found on official RPC. An empty list from those alone is inconclusive.
   // Try all available sources to prevent falsely reporting a wallet's history.
   if(result===null||call.method==="getSignaturesForAddress"&&Array.isArray(result)&&result.length===0){
    attempts.push({provider:endpoint.label,status:r.status,outcome:result===null?"null":"empty"});
    if(endpoint.reliableEmpty)trustedEmpty={jsonrpc:"2.0",id:call.id,result};continue;
   }
   if(cache&&ck){try{const encoded=JSON.stringify(result);if(encoded.length<2*1024*1024)await cache.put(ck,new Response(encoded,{headers:{"content-type":"application/json","cache-control":"public, max-age="+cacheTTL(call.method)}}));}catch{/* no cache dependency */}}
   return {jsonrpc:"2.0",id:call.id,result};
  }catch(e){attempts.push({provider:endpoint.label,status:"network",outcome:stage+":"+(controller.signal.aborted?"timeout":e instanceof TypeError?"type-error":e instanceof SyntaxError?"invalid-json":"upstream-error")});}finally{clearTimeout(timer);}
 }
 if(trustedEmpty)return trustedEmpty;
 return {jsonrpc:"2.0",id:call.id,error:{code:-32005,message:"Public mainnet read unavailable or inconclusive; no payment attempted",data:{providers:attempts}}};
}
export async function handleExtractionRpc(request:Request):Promise<Response>{
 const url=new URL(request.url),origin=url.origin;
 if(request.method!=="POST")return json({error:"Read-only JSON-RPC POST required"},405,{allow:"POST"});
 const presentedOrigin=request.headers.get("origin");
 if(presentedOrigin&&presentedOrigin!==origin||request.headers.get("sec-fetch-site")==="cross-site")return json({error:"Same-origin wallet request required"},403);
 if(!/^application\/json(?:;|$)/i.test(request.headers.get("content-type")??""))return json({error:"JSON required"},415);
 const length=Number(request.headers.get("content-length")??0);if(length>MAX_REQUEST_BYTES)return json({error:"Public fallback request exceeds limit"},413);
 let raw:unknown;try{raw=JSON.parse(await readBounded(request.body,MAX_REQUEST_BYTES));}catch{return json({error:"Invalid or oversized RPC JSON"},400);}
 const batch=Array.isArray(raw);
 const list:unknown[]=Array.isArray(raw)?raw:[raw];
 if(!list.length||list.length>MAX_BATCH)return json({error:"Public fallback batch must contain 1–5 calls"},400);
 const calls=list.map(x=>validateExtractionRpc(x));
 if(calls.some(x=>x===null))return json({error:"Unsupported method, address/signature or public RPC parameters"},400);
 const valid=calls as Call[];
 if(new Set(valid.map(c=>c.id)).size!==valid.length)return json({error:"Duplicate RPC request ID"},400);
 // Per-isolate safeguard in addition to upstream public provider limits, not a
 // globally authoritative quota. No shared fleet/session pool is spent.
 if(!rate(request.headers.get("cf-connecting-ip")??"unknown",valid.length))return json({error:"Public RPC read rate limit; retry shortly"},429,{"retry-after":"2"});
 const results=await Promise.all(valid.map(c=>lookup(c,origin)));
 return json(batch?results:results[0]);
}
