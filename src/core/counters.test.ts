import assert from "node:assert/strict";
import { test } from "node:test";
import { counters, formatCounter, type CounterState } from "./counters.ts";
import { SOL_MINT, USDC_MINT, TOROSOL_MINT } from "./codec.ts";
import worker from "../worker/index.ts";

const now = 1_800_000_000_000;
function fixture(): CounterState {
  return {
    ok: true, stale: false, pricesAsOf: now,
    prices: { [SOL_MINT]: 0.998, [USDC_MINT]: 1 },
    tokens: [{mint: SOL_MINT, decimals: 9}, {mint: USDC_MINT, decimals: 6}],
    hub: {
      available: true, totalLockedUsd: 0.001, totalLocks: 1, uniqueSavers: 1,
      uptake: {houseLocks: 1, houseWallets: 1, otherLocks: 0, otherWallets: 0},
      recentLocks: [{wallet: TOROSOL_MINT, house: true, verifiedDeposits: true,
        inMint: SOL_MINT, outMint: USDC_MINT, inLockAtomic: "1000000", outLockAtomic: "0", usdLocked: 0.001}],
      leaderboard: [{wallet: TOROSOL_MINT, house: true, lockCount: 1, usdLocked: 0.001}],
    },
  };
}

test("micro-change keeps direction without rendering negative zero", () => {
  const stats = counters(fixture(), null, now, 0.1);
  assert.equal(formatCounter(stats.upnlUsd, true), "-$0.000002");
  assert.equal(formatCounter(stats.upnlPct, true, true), "-0.2%");
  assert.equal(formatCounter(-0, true), "$0.00");
  assert.equal(formatCounter(-1e-12, true), "-$1.0e-12");
  assert.equal(formatCounter(null), "—");
  assert.equal(stats.rakeFeesUsd, 0.1);
  assert.equal(stats.yieldedUsd, null);
  assert.equal(stats.totalEarnedUsd, null);
  assert.equal(stats.uptake?.otherWallets, 0);
});

test("house, empty wallet, missing wallet and feed outage stay distinct", () => {
  const state = fixture();
  const own = counters(state, TOROSOL_MINT, now, 5);
  assert.equal(own.house, true);
  assert.equal(own.rakeFeesUsd, null);
  const empty = counters(state, USDC_MINT, now, 5);
  assert.equal(empty.savedCostUsd, 0);
  assert.equal(empty.uniqueSavers, 0);
  assert.equal(empty.history, "empty");
  assert.ok(!("global" in empty));
  state.hub.totalLocks = 31;
  state.hub.uniqueSavers = 2;
  const unknown = counters(state, USDC_MINT, now, null);
  assert.equal(unknown.lockCount, null);
  assert.equal(unknown.savedCostUsd, null);
  assert.equal(unknown.history, "unknown");
  state.hub.available = false;
  assert.throws(() => counters(state, null, now, null), /unavailable/);
});

test("partial history keeps recorded totals instead of marking the newest rows", () => {
  const state = fixture();
  state.hub.totalLocks = state.hub.leaderboard[0].lockCount = 31;
  state.hub.totalLockedUsd = state.hub.leaderboard[0].usdLocked = 0.03;
  for (const address of [null, TOROSOL_MINT]) {
    const data = counters(state, address, now, null);
    assert.equal(data.savedCostUsd, 0.03);
    assert.equal(data.history, "partial");
    assert.equal(data.upnlUsd, null);
  }
});

test("missing, stale, unknown precision or legacy legs cannot manufacture losses", () => {
  const state = fixture();
  const row = state.hub.recentLocks[0];
  row.outLockAtomic = "1000";
  assert.equal(counters(state, null, now + 60_001, null).savedLiveUsd, null);
  state.stale = true;
  assert.equal(counters(state, null, now, null).savedLiveUsd, null);
  state.stale = false;
  row.verifiedDeposits = false;
  assert.equal(counters(state, null, now, null).history, "legacy");
  assert.equal(counters(state, null, now, null).savedLiveUsd, null);
  row.verifiedDeposits = true;
  delete state.prices![USDC_MINT];
  assert.equal(counters(state, null, now, null).savedLiveUsd, null);
  state.prices![USDC_MINT] = 1;
  state.tokens!.pop();
  assert.equal(counters(state, null, now, null).savedLiveUsd, null);
});

test("real counters route rejects blank and malformed keys and never scopes failed lookups globally", async t => {
  const state = fixture();
  state.pricesAsOf = Date.now();
  const fetch = t.mock.method(globalThis, "fetch", async (url: string) =>
    Response.json(url.endsWith("/api/state") ? state : {result:{value:[null,null]}}));
  const request = (suffix: string) => worker.fetch(new Request("https://wallet.lping.fun/api/counters" + suffix),
    {ASSETS: {fetch: async () => new Response("")}});
  assert.equal((await request("?wallet=")).status, 400);
  assert.equal((await request("?wallet=bad")).status, 400);
  assert.equal(fetch.mock.callCount(), 0);
  const account = await request("?wallet=" + USDC_MINT);
  assert.equal(account.headers.get("cache-control"), "no-store");
  assert.equal((await account.json()).scope, "wallet");
  assert.equal(fetch.mock.callCount(), 1);
  const global = await request("");
  assert.equal((await global.json()).rakeFeesUsd, null);
  state.hub.available = false;
  assert.equal((await request("")).status, 503);
});
