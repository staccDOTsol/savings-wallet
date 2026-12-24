import { useEffect, useMemo, useRef, useState } from "react";
import { CATALOG, CATALOG_SOURCE, BUILT_INS, scanHistory, summarize, quoteLabel, type TxAnalysis, type ScanProgress } from "../../core/history-analysis.ts";
import { SOL_MINT, USDC_MINT, isValidPubkey } from "../../core/codec.ts";
import "../../ui/styles/extraction.css";
const number=(n:number)=>new Intl.NumberFormat("en-US",{maximumSignificantDigits:7}).format(n);
const units=(v:bigint,d:number)=>{const sign=v<0n?"-":"";const n=v<0n?-v:v;const scale=10n**BigInt(d);return sign+n/scale+(d?"."+String(n%scale).padStart(d,"0").replace(/0+$/,""):"").replace(/\.$/,"");};
const date=(t:number|null)=>t===null?"Unknown date":new Date(t*1000).toISOString().slice(0,10);
const initial:ScanProgress={source:"Holosol RPC",discovered:0,loaded:0,missing:0,pages:0,accounts:0,orderUnknown:0,done:false};
type Mark={usd:number;source:string;asOf:string};
const dollars=(n:number|null)=>n===null?"USD unavailable":new Intl.NumberFormat("en-US",{style:"currency",currency:"USD",minimumFractionDigits:2,maximumFractionDigits:Math.abs(n)>0&&Math.abs(n)<.01?6:2}).format(n);
type Metric={key:string;label:string;value:string;quote:string;caption:string};
function getPublicWallets(){try{return (new URL(location.href).searchParams.get("wallet")??"").split(",").filter(isValidPubkey).join(", ");}catch{return"";}}
function safeDownload(name:string,body:string,type:string){const a=document.createElement("a");const url=URL.createObjectURL(new Blob([body],{type}));a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
export default function ExtractionParty({wallets:activeWallets,onBack}:{wallets:string[];onBack:()=>void}){
 const [walletInput,setWalletInput]=useState(getPublicWallets()||activeWallets.filter(Boolean).join(", "));
 const [rpc,setRpc]=useState("https://holosol.xyz/rpc"),[apiKey,setApiKey]=useState("");const [fallback,setFallback]=useState(false),[authKind,setAuthKind]=useState<"prepaid"|"fleet">("prepaid");
 const [limit,setLimit]=useState(0),[page,setPage]=useState(10000),[batch,setBatch]=useState(10000),[bps,setBps]=useState(45);
 const [txs,setTxs]=useState<TxAnalysis[]>([]),[progress,setProgress]=useState(initial),[busy,setBusy]=useState(false),[started,setStarted]=useState(false);
 const [error,setError]=useState(""),[copy,setCopy]=useState(""),[shareWallets,setShareWallets]=useState<string[]>([]);
 const shared=(new URL(location.href)).searchParams;const publicShareParams=new URLSearchParams();for(const k of ["wallet","card","value","quote","loaded","found","from","to"]){const v=shared.get(k);if(v!==null)publicShareParams.set(k,v);}
 const [showRows,setShowRows]=useState(false),[showCatalog,setShowCatalog]=useState(false),[showPositions,setShowPositions]=useState(false);
 const [lastReceiptAt,setLastReceiptAt]=useState(0),[clockNow,setClockNow]=useState(0);
 useEffect(()=>{if(progress.loaded>0)setLastReceiptAt(Date.now());},[progress.loaded]);
 useEffect(()=>{if(!busy)return;setClockNow(Date.now());const timer=setInterval(()=>setClockNow(Date.now()),1000);return()=>clearInterval(timer);},[busy]);
 const [marks,setMarks]=useState<Record<string,Mark>>({});
 const ctl=useRef<AbortController|null>(null);const autoStarted=useRef(false);
 const stats=useMemo(()=>summarize(txs,bps),[txs,bps]);
 const feeByCurrency=useMemo(()=>{const m=new Map<string,{mint:string;decimals:number;amount:bigint}>();const add=(mint:string,decimals:number,amount:bigint)=>{const old=m.get(mint);m.set(mint,{mint,decimals,amount:(old?.amount??0n)+amount});};add(SOL_MINT,9,stats.totalNetwork+stats.tips);for(const f of stats.fees)add(f.mint,f.decimals,f.amount);return [...m.values()];},[stats]);
 const venueFees=useMemo(()=>{
  type FeeLine={mint:string;category:string;decimals:number;amount:bigint};
  const venues=new Map<string,{name:string;lines:Map<string,FeeLine>}>();
  for(const f of stats.fees){
   const venue=venues.get(f.program)??{name:CATALOG[f.program]?.name??f.program,lines:new Map<string,FeeLine>()};
   const key=f.mint+":"+f.category,old=venue.lines.get(key);
   venue.lines.set(key,{mint:f.mint,category:f.category,decimals:f.decimals,amount:(old?.amount??0n)+f.amount});venues.set(f.program,venue);
  }
  return [...venues].map(([program,v])=>({program,name:v.name,lines:[...v.lines.values()]}));
 },[stats]);
 const mintKey=[...new Set([SOL_MINT,USDC_MINT,...feeByCurrency.map(f=>f.mint),...stats.replay.map(r=>r.mint),...stats.rows.map(r=>r.quote)])].sort().join(",");
 const wantedMints=useRef<string[]>([]);wantedMints.current=mintKey.split(",");
 const marksRef=useRef<Record<string,Mark>>({});const refreshPrices=useRef<(()=>void)|null>(null);
 // New receipts may introduce mints several times per second. Don't abort
 // valid in-flight price requests or erase already known marks on every
 // history update. Fetch newly discovered mints and merge each reply.
 useEffect(()=>{const c=new AbortController();let active=true;const attempting=new Set<string>(),lastTry=new Map<string,number>();
  const refresh=()=>{
   const now=Date.now(),needed=wantedMints.current.filter(m=>!attempting.has(m)&&now-(lastTry.get(m)??0)>=60_000&&(!marksRef.current[m]||now-Date.parse(marksRef.current[m].asOf)>=55_000));
   if(!needed.length)return;
   const bases=needed.filter(m=>m===SOL_MINT||m===USDC_MINT),other=needed.filter(m=>m!==SOL_MINT&&m!==USDC_MINT);
   const groups=[...(bases.length?[bases]:[]),...Array.from({length:Math.ceil(other.length/30)},(_,i)=>other.slice(i*30,i*30+30))];
   for(const b of groups){for(const m of b){attempting.add(m);lastTry.set(m,now);}
    void (async()=>{try{
     const r=await fetch("/api/extraction-prices?mints="+encodeURIComponent(b.join(",")),{signal:c.signal,cache:"no-store"});
     if(!r.ok)return;const x=await r.json() as {prices:Record<string,Mark>};
     if(active){marksRef.current={...marksRef.current,...x.prices};setMarks(marksRef.current);}
    }catch{/* Existing valid marks survive transient errors. */}finally{for(const m of b)attempting.delete(m);}})();
   }
  };
  refreshPrices.current=refresh;refresh();const interval=setInterval(refresh,3000);
  return()=>{active=false;refreshPrices.current=null;clearInterval(interval);c.abort();};
 },[]);
 useEffect(()=>{refreshPrices.current?.();},[mintKey]);
 const spotMark=(mint:string)=>{const x=marks[mint];return x&&Number.isFinite(x.usd)&&x.usd>0&&Date.now()-Date.parse(x.asOf)<180000?x:null;};
 const observed=useMemo(()=>{
  const m=new Map<string,{price:number;quote:string;time:number}>();
  for(const t of txs){const r=t.trade;if(r&&Number.isFinite(r.price)&&r.price>0&&(!m.has(r.asset)||m.get(r.asset)!.time<=r.time))m.set(r.asset,{price:r.price,quote:r.quote,time:r.time});}
  return m;
 },[txs]);
 const resolvedMark=(mint:string):Mark|null=>{
  const spot=spotMark(mint);if(spot)return spot;
  const r=observed.get(mint),q=r&&spotMark(r.quote);
  return r&&q?{usd:r.price*q.usd,source:"Last observed wallet execution × current "+quoteLabel(r.quote)+" USD (not spot)",asOf:new Date(r.time*1000).toISOString()}:null;
 };
 const mark=(mint:string)=>resolvedMark(mint)?.usd??null;
 const convert=(amount:number,mint:string)=>amount===0?0:mark(mint)===null?null:amount*mark(mint)!;
 const convertAtoms=(amount:bigint,decimals:number,mint:string)=>convert(Number(amount)/10**decimals,mint);
 const nativeUsd=(amount:bigint,d:number,mint:string)=>dollars(convertAtoms(amount,d,mint))+" ("+units(amount,d)+" "+quoteLabel(mint)+")";
 const venueTotals=venueFees.map(v=>{
  const values=v.lines.map(f=>convertAtoms(f.amount,f.decimals,f.mint));
  const unpriced=new Set(v.lines.filter((f,i)=>f.amount!==0n&&values[i]===null).map(f=>f.mint)).size;
  return {...v,usd:values.some(n=>n!==null)?values.reduce<number>((a,n)=>a+(n??0),0):null,unpriced};
 }).sort((a,b)=>(b.usd??-1)-(a.usd??-1));
 const usdParts=feeByCurrency.map(f=>convertAtoms(f.amount,f.decimals,f.mint));
 const usdSum=usdParts.some(x=>x!==null)?usdParts.reduce<number>((n,v)=>n+(v??0),0):null;
 const unavailableFees=feeByCurrency.filter((f,i)=>f.amount!==0n&&usdParts[i]===null);
 const historicalFeeMarks=feeByCurrency.filter(f=>f.amount!==0n&&!spotMark(f.mint)&&resolvedMark(f.mint));
 const savedParts=stats.replay.map(r=>convertAtoms(r.saved,r.decimals,r.mint));
 const savedUsd=savedParts.some(x=>x!==null)?savedParts.reduce<number>((n,v)=>n+(v??0),0):null;
 const pricedRealizations=stats.realizations.map(r=>({...r,usd:convert(r.pnl,r.quote)})).filter(r=>r.usd!==null);
 const totalPnl=pricedRealizations.length?pricedRealizations.reduce((n,r)=>n+r.usd!,0):null;
 const realizedKeys=useMemo(()=>new Set(stats.realizations.map(r=>r.asset+":"+r.quote)),[stats.realizations]);
 const dates=txs.map(t=>t.time).filter((t):t is number=>t!==null);
 const oldest=dates.length?date(dates.reduce((a,b)=>Math.min(a,b))):"";
 const latest=dates.length?date(dates.reduce((a,b)=>Math.max(a,b))):"";
 const priced=txs.filter(t=>t.trade).length;
 const accounted=priced+stats.ambiguousTx,pricedCoverage=accounted?100*priced/accounted:null;
 const impacts=txs.flatMap(t=>t.spotImpactBps),shortfalls=txs.flatMap(t=>t.spotShortfallBps);const mean=(a:number[])=>a.length?a.reduce((x,y)=>x+y,0)/a.length:0;
 const cards:Metric[]=[];
 const addCard=(key:string,label:string,value:number|null,caption:string)=>{if(value!==null&&Number.isFinite(value))cards.push({key,label,value:String(Number(value.toPrecision(12))),quote:"USD",caption});};
 addCard("fees","FEE EXTRACTION",usdSum,unavailableFees.length?"Priced floor only; unpriced fees excluded":"All decoded fee currencies · USD valuation equivalents; mark methods disclosed");
 if(pricedRealizations.length){const best=pricedRealizations.reduce((x,y)=>x.usd!>y.usd!?x:y);addCard("best-trade","THE BIG W",best.usd,"Best covered trade · "+date(best.time));}
 const months=new Map<string,number>();for(const m of stats.monthly){const usd=convert(m.pnl,m.quote);if(usd!==null)months.set(m.month,(months.get(m.month)??0)+usd);}
 if(months.size){const sorted=[...months.entries()].sort((a,b)=>b[1]-a[1]);addCard("best-month","GOD CANDLE MONTH",sorted[0][1],sorted[0][0]+" · covered realized trades");const worst=sorted[sorted.length-1];addCard("worst-month","THE REKT MONTH",worst[1],worst[0]+" · covered realized trades");}
 const fumbles=stats.worstFumbles.map(f=>({...f,usd:convert(f.value,f.quote)})).filter(f=>f.usd!==null).sort((a,b)=>b.usd!-a.usd!);if(fumbles.length)addCard("fumble","PAPER HANDS RECEIPT",fumbles[0].usd,"Missed upside vs later wallet-observed trade, hindsight only");
 if(stats.replay.length)addCard("savings","SHOULD'VE SAVED DAT",savedUsd,"Counterfactual contributions, not LP yield");
 const urlFor=(m?:Metric)=>{const u=new URL("https://wallet.lping.fun/extraction-party");u.searchParams.set("wallet",shareWallets.join(","));if(m&&!busy&&progress.loaded>0){u.searchParams.set("card",m.key);u.searchParams.set("value",m.value.replace(/,/g,""));u.searchParams.set("quote",m.quote);u.searchParams.set("loaded",String(progress.loaded));u.searchParams.set("found",String(progress.discovered));u.searchParams.set("from",oldest);u.searchParams.set("to",latest);}return u;};
 async function start(automatic=false){
  const addrs=[...new Set(walletInput.split(/[\s,]+/).filter(Boolean))];setError("");
  if(!addrs.length||addrs.some(a=>!isValidPubkey(a))){setError("Enter valid Solana public addresses (EOA/SWIG).");return;}
  if(!Number.isSafeInteger(page)||page<1||!Number.isSafeInteger(batch)||batch<1||!Number.isSafeInteger(limit)||limit<0){setError("Enter positive integer page/batch sizes and a nonnegative transaction budget.");return;}
  setBusy(true);setStarted(true);setShareWallets(addrs);setTxs([]);setProgress(initial);setShowPositions(false);setLastReceiptAt(Date.now());const c=new AbortController();ctl.current=c;
  try {const result=await scanHistory({wallets:addrs,rpc,apiKey:apiKey.trim()||undefined,allowPublicFallback:fallback,provider:!apiKey.trim()&&rpc==="https://holosol.xyz/rpc"?"owned":"holosol",authKind,pageSize:automatic?100:page,batchSize:automatic?100:batch,maxTransactions:automatic?100:limit,signal:c.signal,onProgress:setProgress,onPartial:setTxs});setTxs(result.transactions);setProgress(result.progress);}
  catch(e){setError(e instanceof Error?e.message:"History scan failed");}
  finally{ctl.current=null;setBusy(false);}
 }
 useEffect(()=>{if(!autoStarted.current&&getPublicWallets()){autoStarted.current=true;void start(true);}},[]);
 async function share(m?:Metric){try{await navigator.clipboard.writeText(urlFor(m).href);setCopy(m?.key??"wallet");}catch{setCopy("failed");}}
 const n=(x:bigint)=>nativeUsd(x,9,SOL_MINT);
 return <section className="ep-shell" aria-label="Extraction Party">
  <header className="ep-hero"><button type="button" className="ep-back" onClick={onBack}>← Wallet</button><div className="ep-kicker"><span className="ep-dot"/> SOLANA // ON-CHAIN RECEIPTS // READ ONLY</div>
   <h1>EXTRACTION<br/><em>PARTY!</em></h1><p>Who ate your bags? Audit the tolls, the trades, and the savings you could have made.</p>
   <div className="ep-hero-pill">REAL RECEIPTS · ZERO SIGNATURES · NO FAIRY-TALE RETURNS</div>
  </header>
  {getPublicWallets() && <div className="ep-coverage">Public address preview loads 100 receipts. Select SHOW ME THE DAMAGE for the full history (default), continuing through every cursor until the RPC confirms the end.</div>}
  {shared.has("card") && <div className="ep-coverage">SHARED PUBLIC SNAPSHOT · values supplied by the calculated share link, not independently verified. Rerun the scan to verify the original wallet history. <a href={"/og/extraction.png?"+publicShareParams.toString()} target="_blank" rel="noreferrer">View share image ↗</a></div>}
  <form className="ep-panel ep-inputs" onSubmit={e=>{e.preventDefault();void start();}}>
   <label>Wallet address(es) <span>EOA + Swig smart account; comma-separated</span><textarea aria-label="Public wallet addresses" value={walletInput} onChange={e=>setWalletInput(e.target.value)} disabled={busy} rows={2} placeholder="Solana public address"/></label>
   {activeWallets.length>0&&<button type="button" className="ep-small" disabled={busy} onClick={()=>setWalletInput(activeWallets.join(", "))}>Use my active accounts</button>}
   <details className="ep-details"><summary>RPC + history controls</summary>
    <label>Advanced: direct Holosol RPC (optional)<input value={rpc} type={rpc.includes("/s/")?"password":"url"} onChange={e=>setRpc(e.target.value)} disabled={busy}/></label>
    <label>Existing prepaid API key or session token (optional)<input type="password" value={apiKey} autoComplete="off" onChange={e=>setApiKey(e.target.value)} disabled={busy}/></label>
    <label>Credential kind<select value={authKind} disabled={busy} onChange={e=>setAuthKind(e.target.value==="fleet"?"fleet":"prepaid")}><option value="prepaid">Prepaid session or API key</option><option value="fleet">Existing owned-fleet token</option></select></label>
    <label><span><input type="checkbox" checked={fallback} disabled={busy} onChange={e=>setFallback(e.target.checked)}/> Free public Solana RPC fallback if anonymous Holosol is unfunded (smaller provider limits; no hidden payment)</span></label>
    <div className="ep-grid ep-three">
     <label>Signature page<input type="number" min={1} value={page} onChange={e=>setPage(Number(e.target.value))} disabled={busy}/></label>
     <label>Preferred receipt batch<input type="number" min={1} value={batch} onChange={e=>setBatch(Number(e.target.value))} disabled={busy}/></label>
     <label>Tx budget (0 = all)<input type="number" min={0} value={limit} onChange={e=>setLimit(Number(e.target.value))} disabled={busy}/></label>
    </div>
    <p>Holosol documents any-size signature pages, JSON-RPC batches, and ordered getMultipleAccounts auto-chunking. Owned proxy accepts complete compact archival wire receipts, reuses parsed cache hits and retries unavailable receipts through the parsed route; parallel requests stay within actual Worker transport resources; the preferred batch and signature page never cap total history. Public fallback limits are smaller (1,000 signatures and bounded requests). A funded read session consumes existing credits; no payments are initiated. Credentials stay in browser memory, never in share URLs. Full scans retain finalized receipt analyses locally so refreshes resume without re-fetching them. <a href="https://holosol.xyz/docs" target="_blank" rel="noreferrer">RPC docs ↗</a></p>
   </details>
   <div className="ep-action"><button type="submit" className="ep-go" disabled={busy}>{busy?"Digging receipts…":"SHOW ME THE DAMAGE ↗"}</button>{busy&&<button type="button" className="ep-small" onClick={()=>ctl.current?.abort()}>Stop</button>}</div>
   {error&&<p role="alert" className="ep-warn">{error}</p>}
  </form>
  {started&&<div className="ep-coverage" aria-live="polite"><div><span>{progress.loaded.toLocaleString()}</span> / {progress.discovered.toLocaleString()} discovered so far</div><div>Source: {progress.source} · {progress.accounts} accounts · {progress.pages} pages {progress.restored?("· "+progress.restored.toLocaleString()+" restored locally "):""}· {progress.missing} {busy?"pending":"missing"} · {priced} priced</div><progress max={Math.max(progress.discovered,1)} value={progress.loaded}/><div>{busy?"The discovered count is not the total. P&L finalizes after chain ordering.":progress.done?"Reachable history exhausted":"PARTIAL · "+(progress.reason??"Incomplete coverage")} {oldest&&" · "+oldest+" → "+latest}</div>{busy&&progress.detail&&<div>{progress.detail}</div>}{busy&&lastReceiptAt>0&&<div>Last receipt progress {Math.max(0,Math.floor((clockNow-lastReceiptAt)/1000))}s ago · {progress.loaded?"waiting for more real receipts":"waiting for the first real receipt"}</div>}<p>Known current/historical token accounts are followed; orphaned closed accounts may remain undiscoverable.</p></div>}
  {started&&progress.loaded>0&&<>
  <article className="ep-panel"><div className="ep-kicker">01 // WHO ATE THE MONEY?</div><h2>The extraction invoice</h2><div className="ep-insum"><div className="ep-tiny">INSUM · EVIDENCED USD FLOOR</div><strong>{dollars(usdSum)}</strong><div className="ep-native">{feeByCurrency.map(f=><div key={f.mint}>{nativeUsd(f.amount,f.decimals,f.mint)}</div>)}</div><div className="ep-usd-note">{unavailableFees.length?unavailableFees.length+" unpriced fee currencies excluded. ":""}USD equivalents: current live spot/NAV marks; {historicalFeeMarks.length} currency marks use last observed execution (not current spot). {feeByCurrency.map(f=>[f.mint,resolvedMark(f.mint)] as const).filter(([,v])=>v!==null).map(([m,v])=>quoteLabel(m)+" "+dollars(v!.usd)+" · "+v!.source+" · "+v!.asOf.slice(0,16)+"Z").join(" | ")}</div></div>
   <div className="ep-grid ep-two"><div className="ep-metric"><span>Base network fee</span><b>{n(stats.base)}</b><small>5,000/signature rule where reconcilable; not all validator revenue.</small></div><div className="ep-metric"><span>Priority fees</span><b>{n(stats.priority)}</b><small>Extra fee above reconcilable base.</small></div><div className="ep-metric"><span>Unsplit network fee</span><b>{n(stats.unsplit)}</b><small>Charged, not classified as base/priority.</small></div><div className="ep-metric"><span>Observable Jito tips</span><b>{n(stats.tips)}</b><small>Successful explicit transfers to documented tip accounts. Not proven attack losses.</small></div></div>
   <h3>AMM / launchpad / aggregator</h3>{venueTotals.length?<div className="ep-venue-ledger">{venueTotals.map(v=><details key={v.program} className="ep-venue"><summary><span>{v.name}</span><b>{dollars(v.usd)}{v.unpriced>0&&v.usd!==null&&<small> + unpriced</small>}</b></summary>{v.unpriced>0&&<p>{v.unpriced} unpriced fee {v.unpriced===1?"currency":"currencies"}; not counted as zero.</p>}<div className="ep-ledger">{v.lines.map(f=><div key={f.mint+":"+f.category}><span>{f.category} · {quoteLabel(f.mint)}</span><b>{nativeUsd(f.amount,f.decimals,f.mint)}</b></div>)}</div></details>)}</div>:<p>No decodable attributed program-fee events in fetched history; unknown extraction ≠ zero.</p>}<p>{stats.unknownFeeTx} covered trade transactions have missing/unsupported fee attribution. Vixen instruction identification is wider than exact fee event support.</p>
   <div className="ep-grid ep-two"><div className="ep-metric"><span>MEV victim loss</span><b>UNRESOLVED</b><small>Wallet history cannot establish sandwich counterfactual; direct tips above only.</small></div><div className="ep-metric"><span>Execution slippage / price impact</span><b>{impacts.length?number(mean(impacts)/100)+"% spot move":"UNPRICED"}</b><small>{impacts.length?impacts.length+" decoded Whirlpool fills; mean adverse before/after pool spot movement. ":"No decoded before/after pool state. "}{shortfalls.length?"Mean spot-to-fill shortfall "+number(mean(shortfalls)/100)+"% (includes fees/impact). ":""}Executable quote slippage remains unknown; minOut is a bound. Neither reference measure is added to insum.</small></div></div>
  </article>
  <article className="ep-panel"><div className="ep-kicker">02 // THE BAG LEDGER</div><h2>Moving-average P&amp;L</h2><div className="ep-grid ep-two"><div className="ep-metric"><span>Priced trades</span><b>{priced}</b><small>{stats.ambiguousTx} swaps/order unresolved · {pricedCoverage===null?"no measurable coverage":number(pricedCoverage)+"% priced among identified/ambiguous trades"}.</small></div><div className="ep-metric"><span>Realized exits</span><b>{stats.realizations.length}</b><small>Known cost basis only; USD-equivalent aggregate below.</small></div></div>
   <div className="ep-insum"><div className="ep-tiny">COVERED REALIZED P&L · USD EQUIVALENT</div><strong>{pricedRealizations.length?dollars(totalPnl):"NOT ESTABLISHED"}</strong><div className="ep-usd-note">{stats.realizations.length===0?"No covered realized exits yet. Unknown basis and incomplete history are not zero profit/loss.":"Unpriced or unknown basis excluded; current spot conversion."}</div></div>{stats.rows.length? <><button type="button" className="ep-small" aria-expanded={showPositions} onClick={()=>setShowPositions(!showPositions)}>{showPositions?"Hide":"Show"} all {stats.rows.length.toLocaleString()} token/quote positions</button>{showPositions&&<div className="ep-ledger">{stats.rows.map(r=><div key={r.asset+r.quote} className="ep-position"><a href={"https://solscan.io/token/"+r.asset} target="_blank" rel="noreferrer">{quoteLabel(r.asset)} / {quoteLabel(r.quote)}</a><span>Known qty {number(r.qty)} · {r.qty>0?"avg "+dollars(convert(r.cost/r.qty,r.quote))+" ("+number(r.cost/r.qty)+" "+quoteLabel(r.quote)+")":"no known open cost basis"}</span><b className={r.realized<0?"ep-negative":realizedKeys.has(r.asset+":"+r.quote)?"ep-positive":""}>{realizedKeys.has(r.asset+":"+r.quote)?"Realized "+dollars(convert(r.realized,r.quote))+" ("+number(r.realized)+" "+quoteLabel(r.quote)+")":"No covered realized exit"}</b><span>Last observed execution mark {dollars(convert(r.lastPrice,r.quote))} ({number(r.lastPrice)} {quoteLabel(r.quote)}) · {date(r.lastTime)}</span><span>Unrealized at that mark {dollars(convert(r.qty*r.lastPrice-r.cost,r.quote))} ({number(r.qty*r.lastPrice-r.cost)} {quoteLabel(r.quote)}) (not current spot)</span>{r.unknownQty>0&&<span className="ep-warn">Unresolved quantity {number(r.unknownQty)}</span>}</div>)}</div>}</>:<p>No unambiguous quote-denominated trades in loaded sample.</p>}
   <p>Historical execution price = actual on-chain SOL/USDC trade legs, reconciled wallet balance deltas or attributable Pump/Jupiter route events. Network fees excluded from realized trade returns and displayed separately. Transfers are not buys/sells; unknown or cross-quote basis is excluded. USD equivalents use current snapshot FX/spot marks, not historical USD acquisition costs.</p>
  </article>
  <article className="ep-panel"><div className="ep-kicker">03 // WHAT IF YOU SAVED DAT MONYE</div><h2>The parallel timeline</h2>
   <label>Auto-save basis points per eligible observed leg: {bps} bps<input type="range" min={0} max={255} value={bps} onChange={e=>setBps(Number(e.target.value))}/></label>
   {stats.replay.length>0&&<div className="ep-insum"><div className="ep-tiny">TOTAL MODELED CONTRIBUTIONS · USD EQUIVALENT</div><strong>{dollars(savedUsd)}</strong><div className="ep-usd-note">Current spot equivalent of the modeled contributions; not actual yield.</div></div>}{stats.replay.length?stats.replay.map(r=><div key={r.mint} className="ep-replay"><span>{r.trades} covered {quoteLabel(r.mint)} legs · 90/10 split</span><strong>{nativeUsd(r.saved,r.decimals,r.mint)}</strong><small>{nativeUsd(r.rake,r.decimals,r.mint)} modeled rake</small></div>):<p>No eligible unsaved SOL/USDC swap legs in this sample.</p>}
   <p>Contribution-only replay, time-ordered actual swaps at observed execution amounts. Existing LP-zap transactions excluded. Assumes eligible funding, lock availability, unchanged execution and no incremental rent/fees. Historical liquidity, fees, LP yield and execution feasibility not independently recovered; unknown, never projected. Does not claim these balances would exist today.</p>
  </article>
  <article className="ep-panel ep-full"><div className="ep-kicker">04 // PUBLIC RECEIPTS</div><h2>Send the receipts</h2><p>Share public wallet-address snapshots. Metrics are computed in your browser from the fetched sample; every public link discloses scope, and recipients can rerun the analysis. No automated posting.</p>
   <div className="ep-share-grid">{cards.map((m,i)=><div className="ep-share" key={m.key+m.quote+i}><span>{m.label}</span><strong>{dollars(Number(m.value))} <small>USD</small></strong><small>{m.caption}</small><button type="button" disabled={busy} className="ep-small" onClick={()=>void share(m)}>{copy===m.key?"COPIED ✓":"COPY SHARE LINK"}</button><a href={busy?"#":"/og/extraction.png?"+urlFor(m).searchParams.toString()} target="_blank" rel="noreferrer">Open PNG card ↗</a></div>)}</div>
   <button type="button" disabled={busy} className="ep-small" onClick={()=>void share()}>{copy==="wallet"?"COPIED ✓":"COPY PUBLIC WALLET LINK"}</button>
   <button type="button" className="ep-small" onClick={()=>safeDownload("extraction-party-onchain-receipts.json",JSON.stringify({source:progress.source,wallets:shareWallets,coverage:progress,transactions:txs,summary:stats,usdSpotMarks:marks,usdEquivalent:{fees:usdSum,realizedPnl:totalPnl,savings:savedUsd}},(_,v)=>typeof v==="bigint"?v.toString():v,2),"application/json")}>EXPORT RECEIPTS ↓</button>
   <button type="button" className="ep-small" onClick={()=>setShowRows(!showRows)}>{showRows?"Hide":"Show"} transaction receipts</button>
   {showRows&&<div className="ep-ledger">{txs.slice(0,100).map(t=><div key={t.signature}><a href={"https://solscan.io/tx/"+t.signature} target="_blank" rel="noreferrer">{date(t.time)} · {t.signature.slice(0,8)}…</a><span>{n(t.networkFee)} network · {t.instructions.join(", ")||"unclassified"}</span></div>)}<small>First 100 displayed; JSON includes all loaded receipts.</small></div>}
  </article>
  </>}
  <article className="ep-panel ep-full"><div className="ep-kicker">SOURCE COVERAGE</div><h2>Yellowstone Vixen adapter atlas</h2><p>{Object.keys(CATALOG).length} dedicated legacy protocol parsers · {Object.values(CATALOG).reduce((n,p)=>n+Object.keys(p.instructions).length,0)} instruction variants from pinned source. New Shipstern is codegen-first; four native program parsers and block/slot streams. Exact fee support is narrower.</p><button type="button" className="ep-small" onClick={()=>setShowCatalog(!showCatalog)}>{showCatalog?"HIDE":"OPEN"} ALL ADAPTER INSTRUCTIONS</button><a className="ep-small" href={CATALOG_SOURCE} target="_blank" rel="noreferrer">PINNED SOURCE ↗</a>
   {showCatalog&&<div className="ep-catalog">{Object.entries(CATALOG).map(([id,p])=><details key={id}><summary>{p.name} · {Object.keys(p.instructions).length} instructions</summary><code>{id}</code><div>{Object.keys(p.instructions).join(" · ")}</div></details>)}{Object.entries(BUILT_INS).map(([id,name])=><p key={id}>{name} <code>{id}</code></p>)}</div>}
  </article>
 </section>;
}
