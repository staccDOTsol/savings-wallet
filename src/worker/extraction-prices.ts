import {isValidPubkey,SOL_MINT,USDC_MINT} from "../core/codec.ts";
type Mark={usd:number;source:string;asOf:string};
const cache=new Map<string,Mark>();
const fmt=(d:unknown)=>new Response(JSON.stringify(d),{headers:{"content-type":"application/json","cache-control":"no-store","x-content-type-options":"nosniff"}});
async function getJson(url:string):Promise<unknown>{
 const c=new AbortController(),t=setTimeout(()=>c.abort(),6000);
 try{const r=await fetch(url,{headers:{accept:"application/json"},redirect:"manual",signal:c.signal});if(!r.ok)throw Error("Price upstream "+r.status);return await r.json();}finally{clearTimeout(t);}
}
const sharedOwned=new Map<string,{expires:number;value?:unknown;pending?:Promise<unknown>}>();
function getOwned(url:string):Promise<unknown>{
 const old=sharedOwned.get(url);if(old?.pending)return old.pending;if(old?.value!==undefined&&old.expires>Date.now())return Promise.resolve(old.value);
 const pending=getJson(url).then(value=>{sharedOwned.set(url,{expires:Date.now()+15000,value});return value;}).catch(e=>{sharedOwned.delete(url);throw e;});
 sharedOwned.set(url,{expires:0,pending});return pending;
}
const price=(x:unknown)=>{const n=Number(x);return Number.isFinite(n)&&n>0?n:null;};
export async function handleExtractionPrices(request:Request):Promise<Response>{
 const u=new URL(request.url),mints=[...new Set((u.searchParams.get("mints")??"").split(",").filter(Boolean))];
 if(request.method!=="GET"||mints.length===0||mints.length>30||mints.some(m=>!isValidPubkey(m)))return new Response("Invalid mint batch",{status:400});
 const data:Record<string,Mark>={},now=Date.now();
 for(const m of mints){const x=cache.get(m);if(x&&now-Date.parse(x.asOf)<30000)data[m]=x;}
 const mark=(m:string,usd:number,source:string,asOf=new Date().toISOString())=>{const x={usd,source,asOf};data[m]=x;cache.set(m,x);};
 // The owned unified state endpoint publishes its actual Jupiter v3 price
 // timestamp. Never turn a stale/unknown/fixture price into a current mark.
 const toro="Gmd2K22WVRjhMH7eFfAWNa2y782zKSgHcgd8Gd457Mzt";
 const [live,state]=await Promise.all([
  mints.some(m=>!data[m])?getOwned("https://jup.lping.fun/api/state").catch(()=>null):null,
  mints.includes(toro)&&!data[toro]?getOwned("https://torosol.fun/api/state").catch(()=>null):null
 ]) as [{ok?:boolean;prices?:Record<string,unknown>;pricesAsOf?:number;stale?:boolean}|null,{fetchedAt?:string;prices?:{navUsd?:number};epoch?:{poolLastUpdateEpoch?:number;needsEpochCrank?:boolean}}|null];
 const asOf=Number(live?.pricesAsOf);
 if(live?.ok===true&&live.stale===false&&Number.isFinite(asOf)&&asOf<=now+10000&&now-asOf<120000&&live.prices){
  for(const m of mints)if(!data[m]){const v=price(live.prices[m]);if(v!==null)mark(m,v,"Owned LPing JUP · Jupiter v3",new Date(asOf).toISOString());}
 }
 // Reserve NAV has its own source timestamp and is not an executable pool price.
 if(mints.includes(toro)&&!data[toro]&&state){
  const at=Date.parse(state.fetchedAt??""),v=price(state.prices?.navUsd);
  if(v!==null&&Number.isFinite(at)&&at<=now+10000&&now-at<120000)mark(toro,v,"Owned toroSOL · reported reserve NAV (not spot)"+(state.epoch?.needsEpochCrank?" · epoch update pending":""),new Date(at).toISOString());
 }
 // The owned JUP state currently publishes a finite mint set. Explicitly
 // attributed public spot fallbacks preserve coverage without pretending
 // the currently keyless Atlas compatibility surface produced live prices.
 await Promise.all(([ [SOL_MINT,"SOL"],[USDC_MINT,"USDC"] ] as const).filter(([m])=>mints.includes(m)&&!data[m]).map(async([m,t])=>{try{const p=await getJson("https://api.coinbase.com/v2/prices/"+t+"-USD/spot") as {data?:{amount?:string;base?:string;currency?:string}};const v=price(p.data?.amount);if(v!==null&&p.data?.base===t&&p.data.currency==="USD")mark(m,v,"Coinbase spot");}catch{}}));
 const missing=mints.filter(m=>!data[m]);
 if(missing.length)try{
  const pairs=await getJson("https://api.dexscreener.com/tokens/v1/solana/"+missing.join(",")) as Array<{chainId?:string;baseToken?:{address?:string};priceUsd?:string;liquidity?:{usd?:number}}>;
  if(Array.isArray(pairs))for(const m of missing){
   const v=pairs.filter(p=>p.chainId==="solana"&&p.baseToken?.address===m&&price(p.priceUsd)!==null&&price(p.liquidity?.usd)!==null).sort((a,b)=>Number(b.liquidity?.usd)-Number(a.liquidity?.usd))[0];
   if(v){const vUsd=price(v.priceUsd);if(vUsd!==null)mark(m,vUsd,"DEX Screener highest-liquidity quoted pool");}
  }
 }catch{}
 // Evict expired marks rather than allowing a growing user-defined mint cache.
 for(const [m,v] of cache)if(now-Date.parse(v.asOf)>120000)cache.delete(m);
 return fmt({prices:data,missing:mints.filter(m=>!data[m]),valuation:"USD valuation equivalents; owned LPing JUP spot and toroSOL reported reserve NAV first, explicitly attributed public price fallback"});
}
