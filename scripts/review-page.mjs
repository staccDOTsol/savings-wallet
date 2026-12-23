// Local, read-only review of a fresh extension install. No signing methods.
import { createServer } from "node:http";
const page = `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Savings Wallet · Connection check</title>
<style>
  html{color-scheme:dark;background:#0a0d12;color:#eff3f6;font:16px system-ui}
  main{margin:12vh auto;width:min(90%,28rem)}
  p{color:#b5bdc8} h1{font-size:1.7rem}
  button{font:inherit;font-weight:650;padding:.8rem 1.2rem;border:0;border-radius:.65rem;color:#122004;background:#a3e635}
  button:disabled{opacity:.5}
</style>
<main><p>Savings Wallet · Local check</p>
<h1 id="status" role="status">Checking extension…</h1>
<p>No signature or payment. Dismiss the wallet request to finish.</p>
<button disabled>Check connection</button></main>
<script>
const state = document.querySelector("h1"), button = document.querySelector("button");
let wallet;
function register(...all) {
  wallet = all.find(w => w.name === "Savings Wallet" && w.features?.["standard:connect"]) || wallet;
  if (wallet) { state.textContent = "Ready to connect"; button.disabled = false; }
}
addEventListener("wallet-standard:register-wallet", event => event.detail({register}));
dispatchEvent(new CustomEvent("wallet-standard:app-ready", {detail:{register}}));
setTimeout(() => { if (!wallet) state.textContent = "Allow site access and reload"; }, 2000);
button.onclick = async () => {
  button.disabled = true;
  state.textContent = "Dismiss the wallet request";
  try {
    await wallet.features["standard:connect"].connect();
    state.textContent = "Already connected · use a fresh profile";
  } catch(error) {
    state.textContent = /closed|rejected by user/i.test(error.message) ? "Request declined" :
      /unreachable|expired|timed out|reloaded/i.test(error.message) ? "Request expired · try again" :
      "Could not open the wallet";
  } finally { button.disabled = false; }
};
</script></html>`;
const server = createServer((req,res) => {
  if (req.url !== "/" || req.method !== "GET") { res.writeHead(404).end(); return; }
  res.writeHead(200, {"Content-Type":"text/html; charset=utf-8", "Cache-Control":"no-store"});
  res.end(page);
});
server.listen(0, "127.0.0.1", () => console.log("Open http://127.0.0.1:" + server.address().port + "/"));
