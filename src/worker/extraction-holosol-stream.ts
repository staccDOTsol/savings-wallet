import {validateExtractionRpc,readBounded,withoutArchiveHints,type ExtractionRpcCall as Call} from './extraction-rpc.ts';
import {validHolosolExtractionResult} from "./extraction-holosol-rpc.ts";
const EDGE='https://holosol.xyz/';
// Transport rather than history-count limits. A Worker isolate has 128 MiB.
const REQUEST_BYTES=8*1024*1024, RECEIPT_BYTES=24*1024*1024, VERIFIED_CACHE_BYTES=4*1024*1024;
const TTL=86400*30;const enc=new TextEncoder();
type Reply={jsonrpc:'2.0';id:number;result?:unknown;error?:{code:number;message:string}};
type Summary={type:'summary';expected:number;received:number;errors:number;complete:boolean;cache:'hit'|'miss'};
const obj=(x:unknown):x is Record<string,any>=>!!x&&typeof x==='object'&&!Array.isArray(x);
const error=(id:number,code:number,message:string):Reply=>({jsonrpc:'2.0',id,error:{code,message}});
const json=(body:unknown,status:number,extra:Record<string,string>={})=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer',...extra}});
const streamHeaders={'content-type':'application/x-ndjson; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer','x-extraction-provider':'holosol-owner-stream'};
const activePeers=new Map<string,number>();let activeBytes=0;
// Budget concurrent parsed input by actual bytes, not number of requests.
// 128 MiB Worker isolate; keep decoded receipt, cache and stream buffers room.
function admit(peer:string,bytes:number):(()=>void)|null{const work=Math.max(1024,bytes*4),n=activePeers.get(peer)??0;if(n+work>32*1024*1024||activeBytes+work>64*1024*1024)return null;activePeers.set(peer,n+work);activeBytes+=work;let released=false;return()=>{if(released)return;released=true;activeBytes-=work;const k=(activePeers.get(peer)??work)-work;if(k<=0)activePeers.delete(peer);else activePeers.set(peer,k);};}
function resultMatches(c:Call,v:unknown):boolean{return obj(v)&&Number.isSafeInteger(v.slot)&&v.slot>=0&&validHolosolExtractionResult(c,v);}
function sizeError(v:unknown):boolean {return obj(v)&&obj(v.error)&&v.error.code===-32602&&typeof v.error.message==='string'&&/batch.{0,90}(?:max(?:imum)?|limit|exceed|too (?:large|many))|(?:max(?:imum)?|limit|exceed).{0,90}batch/i.test(v.error.message);}
function safeError(v:unknown):{code:number;message:string}{const code=obj(v)&&Number.isSafeInteger(v.code)?v.code:-32005;return{code,message:code===-32019?'Holosol archive unavailable; coverage unknown':code===-32042?'Holosol credits required; no payment attempted':`Holosol RPC ${code}`};}
/** Incremental scanner for a top-level JSON array of objects (or singular RPC error).
 * Decodes each JSON object separately, handles arbitrary UTF-8/chunk boundaries,
 * quoted brackets, backslash escapes and nested arrays; never buffers the whole array.
 * The bounded object is parsed normally to avoid trusting partial tokens. */
export async function* streamJsonObjects(body:ReadableStream<Uint8Array>,signal:AbortSignal):AsyncGenerator<{value:unknown;single:boolean}> {
 const reader=body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});
 let root:'start'|'array'|'single'|'done'='start',phase:'value-or-end'|'value'|'comma-or-end'='value-or-end';
 let depth=0,inString=false,escaped=false,parts:string[]=[],size=0;
 let complete=false;const abort=()=>{void reader.cancel().catch(()=>{});};signal.addEventListener('abort',abort,{once:true});
 try{while(true){if(signal.aborted)throw new Error('Cancelled');const chunk=await reader.read();const text=decoder.decode(chunk.value,{stream:!chunk.done});let from=depth>0?0:-1;
  const append=(value:string)=>{if(!value.length)return;size+=value.length;if(size>RECEIPT_BYTES)throw new Error('Single receipt exceeds the Worker memory envelope');parts.push(value);};
  for(let i=0;i<text.length;i++){const ch=text[i];
   if(depth===0){if(/\s/.test(ch))continue;if(root==='done')throw new Error('Trailing data after Holosol JSON');
    if(root==='start'){if(ch==='['){root='array';phase='value-or-end';continue;}if(ch==='{'){root='single';depth=1;from=i;continue;}throw new Error('Expected Holosol JSON array');}
    if(root==='array'){if(phase==='comma-or-end'){if(ch===','){phase='value';continue;}if(ch===']'){root='done';continue;}throw new Error('Missing JSON array separator');}if(ch===']'&&phase==='value-or-end'){root='done';continue;}if(ch==='{'){depth=1;from=i;continue;}throw new Error('Expected a JSON-RPC object');}
    throw new Error('Malformed Holosol JSON');
   }
   if(inString){if(escaped)escaped=false;else if(ch==='\\')escaped=true;else if(ch==='"')inString=false;continue;}
   if(ch==='"'){inString=true;continue;}if(ch==='{'||ch==='[')depth++;else if(ch==='}'||ch===']'){depth--;if(depth===0){append(text.slice(from,i+1));from=-1;const value:unknown=JSON.parse(parts.join(''));parts=[];size=0;const single=root==='single';if(single)root='done';else phase='comma-or-end';yield{value,single};}}
  }
  if(depth>0&&from>=0)append(text.slice(from));if(chunk.done){if(root!=='done'||depth!==0)throw new Error('Holosol response ended before JSON completion');complete=true;break;}
 }}finally{signal.removeEventListener('abort',abort);if(!complete)try{await reader.cancel();}catch{}reader.releaseLock();}
}
async function* upstreamRows(calls:Call[],key:string,signal:AbortSignal):AsyncGenerator<unknown> {
 if(signal.aborted)throw new Error('Cancelled');
 const response=await fetch(EDGE,{method:'POST',headers:{'content-type':'application/json','accept':'application/json','x-api-key':key,'user-agent':'Savings-Wallet/Extraction-Party'},body:JSON.stringify(calls),signal,redirect:'manual'});
 const split=async function*(){if(calls.length<2)throw new Error('Upstream rejected a single receipt size');const mid=Math.ceil(calls.length/2);yield* upstreamRows(calls.slice(0,mid),key,signal);yield* upstreamRows(calls.slice(mid),key,signal);};
 if(response.status===413){await response.body?.cancel();yield* split();return;}
 if(!response.ok){let explicitSize=false;if(response.status===400)try{explicitSize=sizeError(JSON.parse(await readBounded(response.body,64*1024)));}catch{}else await response.body?.cancel();if(explicitSize){yield* split();return;}throw new Error(response.status===401||response.status===403?'Holosol owner credential rejected':response.status===402?'Holosol credits required; no payment made':response.status===429?'Holosol upstream is rate limited':`Holosol upstream HTTP ${response.status}`);}
 if(!response.body)throw new Error('Holosol returned empty response');
 for await(const parsed of streamJsonObjects(response.body,signal)){if(parsed.single&&sizeError(parsed.value)){yield* split();return;}yield parsed.value;}
}
async function batchCacheKey(origin:string,calls:Call[]):Promise<Request>{const bytes=enc.encode(JSON.stringify(calls.map(c=>withoutArchiveHints(c).params)));const h=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));return new Request(origin+'/__extraction_holosol_stream_v2/'+Array.from(h,x=>x.toString(16).padStart(2,'0')).join(''));}
export async function handleHolosolExtractionStream(request:Request,key?:string,ctx?:{waitUntil(p:Promise<unknown>):void}):Promise<Response>{
 const origin=new URL(request.url).origin;
 if(request.method!=='POST')return json({error:'Read-only JSON-RPC array POST required'},405,{allow:'POST'});
 if(request.headers.get('origin')&&request.headers.get('origin')!==origin||request.headers.get('sec-fetch-site')==='cross-site')return json({error:'Same-origin wallet request required'},403);
 if(!/^application\/json(?:;|$)/i.test(request.headers.get('content-type')??''))return json({error:'JSON required'},415);
 if(!key?.trim())return json({error:'Holosol owner read credential is not configured'},503);
 if(Number(request.headers.get('content-length')??0)>REQUEST_BYTES)return json({error:'Request exceeds Worker body envelope; split by transport bytes'},413);
 let raw:unknown;try{raw=JSON.parse(await readBounded(request.body,REQUEST_BYTES));}catch{return json({error:'Invalid JSON or exceeds Worker body envelope'},400);}
 if(!Array.isArray(raw)||!raw.length)return json({error:'Nonempty finalized getTransaction JSON-RPC array required'},400);
 const calls:Call[]=[],callerIds:number[]=[],callerUnique=new Set<number>();for(let i=0;i<raw.length;i++){const c=validateExtractionRpc(raw[i],true);if(!c||c.method!=='getTransaction'||callerUnique.has(c.id))return json({error:'Only finalized base64/jsonParsed getTransaction with unique positive integer IDs'},400);callerIds.push(c.id);callerUnique.add(c.id);calls.push({...c,id:i+1});}
 const callerRow=(row:Reply):Reply=>({...row,id:callerIds[row.id-1]});
 const cache=(globalThis.caches as unknown as {default?:Cache}|undefined)?.default;const cacheKey=cache?await batchCacheKey(origin,calls):null;
 if(cache&&cacheKey)try{const hit=await cache.match(cacheKey);if(hit?.body&&hit.headers.get('x-extraction-verified-complete')==='1'){const cached=await readBounded(hit.body,VERIFIED_CACHE_BYTES),rows=cached.trimEnd().split('\n').map(l=>JSON.parse(l));const summary=rows.pop();const ids=new Set<number>();if(summary?.type==='summary'&&summary.complete===true&&summary.expected===calls.length&&rows.length===calls.length&&rows.every(row=>obj(row)&&row.jsonrpc==='2.0'&&Number.isSafeInteger(row.id)&&row.id>=1&&row.id<=calls.length&&!ids.has(row.id)&&ids.add(row.id)&&resultMatches(calls[row.id-1],row.result))){const body=rows.map(row=>JSON.stringify(callerRow(row))).join('\n')+'\n'+JSON.stringify({...summary,cache:'hit'})+'\n';return new Response(body,{headers:{...streamHeaders,'x-extraction-stream-cache':'hit'}});}}}catch{}
 const release=admit(request.headers.get('cf-connecting-ip')??'unknown',enc.encode(JSON.stringify(calls)).byteLength);if(!release)return json({error:'Holosol streaming capacity busy; retry this same batch'},429,{'retry-after':'2'});
 const controller=new AbortController();const clientAbort=()=>controller.abort();if(request.signal.aborted)controller.abort();else request.signal.addEventListener('abort',clientAbort,{once:true});
 const cleanup=()=>{request.signal.removeEventListener('abort',clientAbort);release();};
 const seen=new Uint8Array(calls.length);let received=0,errors=0,integrity=true;let cacheBytes=0,cacheParts:Uint8Array[]|null=cache&&cacheKey?[]:null;
 const withCache=(line:Uint8Array)=>{if(!cacheParts)return;cacheBytes+=line.byteLength;if(cacheBytes>VERIFIED_CACHE_BYTES){cacheParts=null;return;}cacheParts.push(line);};
 const encodeLine=(row:Reply|Summary)=>enc.encode(JSON.stringify(row)+'\n');
 async function* produce():AsyncGenerator<Uint8Array>{try{
  for await(const v of upstreamRows(calls,key!,controller.signal)){if(!obj(v)||v.jsonrpc!=='2.0'||!Number.isSafeInteger(v.id)||v.id<1||v.id>calls.length||seen[v.id-1]){integrity=false;cacheParts=null;continue;}
   const id:number=v.id,c=calls[id-1];seen[id-1]=1;received++;let row:Reply;
   if(obj(v.error)){row={jsonrpc:'2.0',id,error:safeError(v.error)};errors++;cacheParts=null;}
   else if(!resultMatches(c,v.result)){row=error(id,-32019,'Holosol result missing or signature mismatch; coverage unknown');errors++;integrity=false;cacheParts=null;}
   else row={jsonrpc:'2.0',id,result:v.result};const line=encodeLine(row);withCache(line);yield row.id===callerIds[row.id-1]?line:encodeLine(callerRow(row));
  }
 }catch(e){integrity=false;cacheParts=null;if(controller.signal.aborted)return;}
 try{if(controller.signal.aborted)return;for(let i=0;i<calls.length;i++)if(!seen[i]){errors++;yield encodeLine(callerRow(error(i+1,-32005,'Holosol omitted or interrupted receipt; retry this signature')));}
  const summary:Summary={type:'summary',expected:calls.length,received,errors,complete:integrity&&received===calls.length&&errors===0,cache:'miss'};const end=encodeLine(summary);yield end;
  // Cache only the entire successful validated small body; errors, partials,
  // mismatches, duplicates and cancellation cannot commit. Large streams are
  // deliberately not cached until a verified two-phase stream cache is available.
  if(summary.complete&&cacheParts&&cache&&cacheKey){const hitEnd=encodeLine({...summary,cache:'hit'});withCache(hitEnd);if(cacheParts){const bytes=new Uint8Array(cacheBytes);let p=0;for(const part of cacheParts){bytes.set(part,p);p+=part.byteLength;}const put=cache.put(cacheKey,new Response(bytes,{headers:{...streamHeaders,'cache-control':`public, max-age=${TTL}`,'x-extraction-verified-complete':'1'}})).catch(()=>{});if(ctx)ctx.waitUntil(put);else await put;}}
 }finally{cleanup();}}
 const iterator=produce();const body=new ReadableStream<Uint8Array>({async pull(out){try{const next=await iterator.next();if(next.done){cleanup();out.close();}else out.enqueue(next.value);}catch{cleanup();out.error(new Error('Holosol stream interrupted'));}},async cancel(){controller.abort();try{await iterator.return(undefined);}finally{cleanup();}}});
 return new Response(body,{headers:{...streamHeaders,'x-extraction-stream-cache':'miss'}});
}
