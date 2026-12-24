import { isValidPubkey } from "../core/codec.ts";
const labels:Record<string,string>={fees:"FEE EXTRACTION","best-trade":"THE BIG W","best-month":"GOD CANDLE MONTH","worst-month":"THE REKT MONTH",fumble:"PAPER HANDS RECEIPT",savings:"SHOULD HAVE SAVED DAT"};
export type Share={wallets:string[];card:string;value:string;quote:string;loaded:number;found:number;from:string;to:string;};
export function parseExtractionShare(url:URL):Share|null {
 const wallets=[...new Set((url.searchParams.get("wallet")??"").split(",").filter(Boolean))];
 if(wallets.length>16||wallets.some(w=>!isValidPubkey(w)))return null;
 const card=url.searchParams.get("card")??"",raw=url.searchParams.get("value")??"",quote=url.searchParams.get("quote")??"";
 const valid=Object.hasOwn(labels,card)&&/^-?\d{1,21}(\.\d{1,18})?([eE][+-]?\d{1,2})?$/.test(raw)&&Number.isFinite(Number(raw))&&Math.abs(Number(raw))<=1e21&&["SOL","USDC","USD"].includes(quote);
 const loaded=Number(url.searchParams.get("loaded")??0),found=Number(url.searchParams.get("found")??0);
 const sample=valid&&Number.isSafeInteger(loaded)&&Number.isSafeInteger(found)&&loaded>0&&found>=loaded;
 const day=(k:string)=>{const d=url.searchParams.get(k)??"";return /^\d{4}-\d{2}-\d{2}$/.test(d)?d:"";};
 return{wallets,card:sample?card:"",value:sample?raw:"",quote:sample?quote:"",loaded:sample?loaded:0,found:sample?found:0,from:day("from"),to:day("to")};
}
export function shareParams(s:Share):URLSearchParams {const q=new URLSearchParams();if(s.wallets.length)q.set("wallet",s.wallets.join(","));if(s.card){q.set("card",s.card);q.set("value",s.value);q.set("quote",s.quote);q.set("loaded",String(s.loaded));q.set("found",String(s.found));if(s.from)q.set("from",s.from);if(s.to)q.set("to",s.to);}return q;}
const esc=(s:string)=>s.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
export function extractionHtml(shell:string,s:Share,origin:string):string{
 const q=shareParams(s).toString(),page=origin+"/extraction-party"+(q?"?"+q:""),image=origin+"/og/extraction.png"+(q?"?"+q:"");
 const title=s.card?labels[s.card]+" · "+s.value+" "+s.quote:"Extraction Party! · Savings Wallet";
 const description=s.card?"Shared browser calculation · "+s.loaded+" / "+s.found+" discovered receipts. Rerun to verify; partial sample, not independently verified.":"Audit on-chain fee extraction, cost basis and the savings timeline.";
 let html=shell.replace(/<title>[^<]*<\/title>/i,"<title>"+esc(title)+"</title>").replace(/<meta\s+(?:property|name)="(?:og:[^"]+|twitter:[^"]+)"[^>]*>/gi,"");
 html=html.replace("</head>",'<meta property="og:title" content="'+esc(title)+'"><meta property="og:type" content="website"><meta property="og:url" content="'+esc(page)+'"><meta property="og:description" content="'+esc(description)+'"><meta property="og:image" content="'+esc(image)+'"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="'+esc(title)+'"><meta name="twitter:description" content="'+esc(description)+'"><meta name="twitter:image" content="'+esc(image)+'"></head>');
 return html;
}
const glyphs:Record<string,string>={
 A:"01110100011000111111100011000110001",B:"11110100011000111110100011000111110",C:"01111100001000010000100001000001111",D:"11110100011000110001100011000111110",E:"11111100001000011110100001000011111",F:"11111100001000011110100001000010000",G:"01111100001000010111100011000101111",H:"10001100011000111111100011000110001",I:"11111001000010000100001000010011111",J:"00111000100001000010000101001001100",K:"10001100101010011000101001001010001",L:"10000100001000010000100001000011111",M:"10001110111010110101100011000110001",N:"10001110011010110011100011000110001",O:"01110100011000110001100011000101110",P:"11110100011000111110100001000010000",Q:"01110100011000110001101011001001101",R:"11110100011000111110101001001010001",S:"01111100001000001110000010000111110",T:"11111001000010000100001000010000100",U:"10001100011000110001100011000101110",V:"10001100011000110001100010101000100",W:"10001100011000110101101011101110001",X:"10001100010101000100010101000110001",Y:"10001100010101000100001000010000100",Z:"11111000010001000100010001000011111",
 "0":"01110100011001110101110011000101110","1":"00100011000010000100001000010001110","2":"01110100010000100010001000100011111","3":"11110000010000101110000010000111110","4":"00010001100101010010111110001000010","5":"11111100001000011110000010000111110","6":"01110100001000011110100011000101110","7":"11111000010001000100010000100001000","8":"01110100011000101110100011000101110","9":"01110100011000101111000010000101110",
 "-":"00000000000000011111000000000000000",".":"00000000000000000000000000010000100","/":"00001000010001000100010001000010000","+":"00000001000010011111001000010000000","!":"00100001000010000100001000000000100",":":"00000001000010000000001000010000000"," ":"00000000000000000000000000000000000"};
const table=Uint32Array.from({length:256},(_,n)=>{for(let i=0;i<8;i++)n=(n&1)?0xedb88320^(n>>>1):n>>>1;return n>>>0;});
const uint32=(n:number)=>Uint8Array.of(n>>>24,n>>>16,n>>>8,n);
function crc(b:Uint8Array){let c=0xffffffff;for(const x of b)c=table[(c^x)&255]^(c>>>8);return(c^0xffffffff)>>>0;}
function concat(parts:Uint8Array[]){const b=new Uint8Array(parts.reduce((n,p)=>n+p.length,0));let at=0;for(const p of parts){b.set(p,at);at+=p.length;}return b;}
function chunk(kind:string,data:Uint8Array){const td=concat([new TextEncoder().encode(kind),data]);return concat([uint32(data.length),td,uint32(crc(td))]);}
export async function extractionPng(s:Share):Promise<Uint8Array<ArrayBuffer>>{
 const w=1200,h=630,raw=new Uint8Array(h*(w*3+1)),stride=w*3+1;
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){const light=Math.max(0,1-Math.hypot(x-1000,y-100)/850);const grid=x%75===0||y%75===0?5:0;const i=y*stride+1+x*3;raw[i]=8+light*15+grid;raw[i+1]=15+light*28+grid;raw[i+2]=11+light*11+grid;}
 const rect=(x:number,y:number,ww:number,hh:number,c:number[])=>{for(let a=Math.max(0,y);a<Math.min(h,y+hh);a++)for(let b=Math.max(0,x);b<Math.min(w,x+ww);b++){const i=a*stride+1+b*3;raw.set(c,i);}};
 const text=(v:string,x:number,y:number,size:number,c:number[])=>{for(const ch of v.toUpperCase()){const g=glyphs[ch]??glyphs[" "];for(let i=0;i<35;i++)if(g[i]==="1")rect(x+(i%5)*size,y+Math.floor(i/5)*size,size,size,c);x+=6*size;}};
 const lime=[182,255,77],white=[239,248,232],muted=[161,196,149];
 rect(52,52,1096,526,[11,24,14]);rect(52,52,1096,3,lime);rect(52,575,1096,3,[54,80,48]);rect(88,82,12,12,lime);
 text("SAVINGS WALLET / ON-CHAIN RECEIPTS",118,78,3,muted);
 text("EXTRACTION PARTY!",88,132,8,white);
 if(s.card){text(labels[s.card],88,240,4,muted);const v=(Number(s.value).toLocaleString("en-US",{maximumSignificantDigits:7,useGrouping:false})+" "+s.quote).slice(0,24);
  text(v,88,290,Math.min(12,Math.floor(1020/(Math.max(1,v.length)*6))),lime);
  text("SHARED SAMPLE: "+s.loaded+" / "+s.found+" RECEIPTS",88,436,3,white);
  text("BROWSER CALCULATION - RERUN TO VERIFY",88,478,3,muted);
 }else{text("WHO ATE YOUR BAGS?",88,294,7,lime);text("FEES / P AND L / SAVINGS REPLAY",88,420,4,muted);}
 const addr=s.wallets[0];if(addr)text(addr.slice(0,8)+"..."+addr.slice(-6)+(s.wallets.length>1?" / "+s.wallets.length+" ACCOUNTS":""),88,523,3,muted);
 const compressed=new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream("deflate"))).arrayBuffer());
 const ihdr=concat([uint32(w),uint32(h),Uint8Array.of(8,2,0,0,0)]);
 return concat([Uint8Array.of(137,80,78,71,13,10,26,10),chunk("IHDR",ihdr),chunk("IDAT",compressed),chunk("IEND",new Uint8Array())]);
}
