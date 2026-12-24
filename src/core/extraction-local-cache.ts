import type { TxAnalysis } from "./history-analysis.ts";
// Local-only, finalized on-chain analyses. Scope by exact wallet set and decoder
// version. Never persist credentials, session tokens, private keys or share data.
const DATABASE="extraction-party-receipts-v1";
const STORE="receipts";
const REVISION="20261223-native-vixen-2";
type Row={scope:string;signature:string;tx:TxAnalysis};
export function receiptScope(wallets:Iterable<string>):string{return REVISION+":"+[...new Set(wallets)].sort().join(",");}
function open():Promise<IDBDatabase>{
 return new Promise((resolve,reject)=>{
  if(typeof indexedDB==="undefined"){reject(Error("Local cache unavailable"));return;}
  const r=indexedDB.open(DATABASE,1);
  r.onupgradeneeded=()=>{const db=r.result;const store=db.createObjectStore(STORE,{keyPath:["scope","signature"]});store.createIndex("scope","scope");};
  r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);r.onblocked=()=>reject(Error("Local cache blocked"));
 });
}
const valid=(x:Row,scope:string):boolean=>x.scope===scope&&typeof x.signature==="string"&&x.tx?.signature===x.signature&&Number.isSafeInteger(x.tx.slot)&&typeof x.tx.networkFee==="bigint"&&Array.isArray(x.tx.ownedAccounts)&&Array.isArray(x.tx.fees);
export async function loadLocalReceipts(scope:string):Promise<TxAnalysis[]>{
 let db:IDBDatabase|undefined;try{
  db=await open();
  return await new Promise<TxAnalysis[]>((resolve,reject)=>{
   const tr=db!.transaction(STORE,"readonly"),r=tr.objectStore(STORE).index("scope").getAll(scope);
   r.onsuccess=()=>resolve((r.result as Row[]).filter(x=>valid(x,scope)).map(x=>x.tx));
   r.onerror=()=>reject(r.error);tr.onabort=()=>reject(tr.error);
  });
 }catch{return [];}finally{db?.close();}
}
export async function saveLocalReceipts(scope:string,txs:TxAnalysis[]):Promise<void>{
 if(!txs.length)return;
 let db:IDBDatabase|undefined;try{
  db=await open();
  await new Promise<void>((resolve,reject)=>{
   const tr=db!.transaction(STORE,"readwrite"),store=tr.objectStore(STORE);
   for(const tx of txs)store.put({scope,signature:tx.signature,tx} satisfies Row);
   tr.oncomplete=()=>resolve();tr.onerror=()=>reject(tr.error);tr.onabort=()=>reject(tr.error);
  });
 }catch{/* Browser storage quota/permissions are optional; no network or lost scan. */}finally{db?.close();}
}
