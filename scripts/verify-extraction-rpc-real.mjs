import assert from "node:assert/strict";
import {handleExtractionRpc,validateExtractionRpc} from "../src/worker/extraction-rpc.ts";
const address=process.argv[2]??"EimgziyPcdpPeQArPdAf1FBLh8G4Mtw8payWdEaXn7cv";
let id=1;
const call=(method,params)=>({jsonrpc:"2.0",id:id++,method,params});
async function run(body,origin="https://wallet.lping.fun"){
 const req=new Request("https://wallet.lping.fun/api/extraction-rpc",{method:"POST",headers:{"content-type":"application/json","origin":origin,"cf-connecting-ip":"verification"},body:JSON.stringify(body)});
 const response=await handleExtractionRpc(req);return{status:response.status,body:await response.json()};
}
const signs=await run(call("getSignaturesForAddress",[address,{limit:2,commitment:"finalized"}]));
assert.equal(signs.status,200);assert(Array.isArray(signs.body.result)&&signs.body.result.length>0,"No live signatures: "+JSON.stringify(signs.body.error??null));
const sig=signs.body.result[0].signature;
const result=await run(call("getTransaction",[sig,{encoding:"jsonParsed",commitment:"finalized",maxSupportedTransactionVersion:1}]));
assert.equal(result.status,200);assert.equal(result.body.result?.transaction?.signatures?.[0],sig);assert.equal(typeof result.body.result?.meta?.fee,"number");
const forbidden=await run(call("sendTransaction",["not-a-transaction",{}]));assert.equal(forbidden.status,400);
const cross=await run(call("getSignaturesForAddress",[address,{limit:2,commitment:"finalized"}]),"https://example.com");assert.equal(cross.status,403);
assert.equal(validateExtractionRpc(call("getSignaturesForAddress",[address,{limit:1001,commitment:"finalized"}])),null);
console.log(JSON.stringify({source:"live fixed Solana public provider, Worker handler",address,signatures:signs.body.result.length,signature:sig,slot:result.body.result.slot,fee:result.body.result.meta.fee,writeBlocked:forbidden.status,crossOriginBlocked:cross.status}));
