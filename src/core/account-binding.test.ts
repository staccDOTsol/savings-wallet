import assert from "node:assert/strict";
import { it } from "node:test";
import { BRIDGE_TIMEOUT_MS, currentConnection } from "./protocol.ts";
import { checkAccounts, checkSigner, checkTransactionAccount, connectedAddress } from "./account-binding.ts";

// Public program addresses only. No accounts are created or opened.
const address = "11111111111111111111111111111111";
const another = "So11111111111111111111111111111111111111112";
const valid = { account: { address, publicKey: new Uint8Array(32) } };
const eoa = { mode: "eoa" } as const;
const smart = { mode: "swig", swigWalletAddress: another } as const;
const queued = { id: "request-1", kind: "connect", origin: "https://example.test", createdAt: 100 } as const;
it("accepts only the same pending connection through the last millisecond", () => {
  assert.equal(currentConnection(queued, { ...queued }, 100 + BRIDGE_TIMEOUT_MS - 1), true);
  assert.equal(currentConnection(queued, queued, 100 + BRIDGE_TIMEOUT_MS), false);
  assert.equal(currentConnection(queued, queued, 99), false);
});
it("drops a closed, replaced or cross-origin connection", () => {
  for (const changed of [null, undefined, { ...queued, id: "replacement" }, { ...queued, createdAt: 101 },
    { ...queued, kind: "signMessage" as const }, { ...queued, origin: "https://other.test" }]) {
    assert.equal(currentConnection(queued, changed, 200), false);
  }
});
it("accepts a matching account or equivalent public account object", () => {
  assert.equal(checkAccounts(address, [valid, {account: {address}}]), address);
});
it("refuses disconnected, missing and empty requests", () => {
  assert.throws(() => checkAccounts(undefined,[valid]), /Connect/);
  assert.throws(() => checkAccounts(address,[{}]), /Reconnect/);
  assert.throws(() => checkAccounts(address,[]), /Missing/);
});
it("rejects one wrong account anywhere in the batch", () => {
  for (const i of [0,1,2]) {
    const batch = [valid,valid,valid];
    batch[i] = {account: {address: another, publicKey: new Uint8Array(32)}};
    assert.throws(() => checkAccounts(address,batch), /Reconnect/);
  }
});
it("rejects conflicting public bytes even when address text agrees", () => {
  for (const bytes of [new Uint8Array(32).fill(7),new Uint8Array(31),new Uint8Array(33)]) {
    assert.throws(() => checkAccounts(address,[{account: {address,publicKey:bytes}}]), /Reconnect/);
  }
});
it("uses the selected smart address, never a stale direct account", () => {
  assert.equal(connectedAddress(smart,address),another);
  checkSigner(another, smart, address, false);
  assert.throws(() => checkSigner(address,smart,address,false), /Reconnect/);
});
it("refuses signer or mode changes and unbound requests", () => {
  checkSigner(address,eoa,address,true);
  assert.throws(() => checkSigner(another,eoa,address,false), /Reconnect/);
  assert.throws(() => checkSigner(address,eoa,another,false), /Reconnect/);
  assert.throws(() => checkSigner(undefined,eoa,address,false), /Reconnect/);
  assert.throws(() => checkSigner(another,smart,null,false), /Reconnect/);
});
it("never returns a direct message signature for a smart-wallet address", () => {
  assert.throws(() => checkSigner(another,smart,address,true), /EOA/);
});

it("requires a matching wire signer, including in a partially signed transaction", () => {
  const tx = {signerPubkeys:[another],staticAddresses:[address,another],programIds:[]};
  assert.throws(() => checkTransactionAccount(address,address,tx,"swig"), /Reconnect/);
  checkTransactionAccount(another,address,tx,"swig");
  checkTransactionAccount(address,address,{...tx,signerPubkeys:[another,address]},"swig");
});
it("requires both the payer and selected smart wallet on a wrapped transaction", () => {
  const tx = {signerPubkeys:[address],staticAddresses:[address,another],programIds:["swig"]};
  checkTransactionAccount(another,address,tx,"swig");
  assert.throws(() => checkTransactionAccount(another,address,{...tx,staticAddresses:[address]},"swig"), /Reconnect/);
  assert.throws(() => checkTransactionAccount(another,address,{...tx,signerPubkeys:[another]},"swig"), /Reconnect/);
});
