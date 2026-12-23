import assert from "node:assert/strict";
import { test } from "node:test";
import { buildAutoSavePlan } from "./auto-save.ts";
import {
  TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, USDC_MINT, decodeBase58, encodeBase58, encodeBase64,
} from "./codec.ts";
import { simulateTx } from "./tx-engine.ts";
import { compileUnsignedTransactionV1 } from "./txv1.ts";
import { isSliceableFungible, mapTokenDelta } from "../ui/token-delta.ts";

const address = (byte: number) => encodeBase58(new Uint8Array(32).fill(byte));
const user = address(1), ata = address(2);

for (const programId of [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID]) {
  const extended = programId === TOKEN_2022_PROGRAM_ID;
  const program = extended ? "Token-2022" : "SPL";
  for (const [raw, decimals, eligible] of [
    [-1n, 0, false], [1n, 0, false], [-500n, 0, false], [500n, 0, false],
    [1n, 6, false], [-1n, undefined, false], [500n, undefined, false],
    [-1_000_000n, 6, true], [1_000_000n, 6, true],
  ] as const) {
    test(`${program} ${raw} atomic units, decimals=${decimals}: simulation → planner + preview`, async (t) => {
      const mint = !extended && decimals === 6 ? USDC_MINT : address(3);
      const wire = compileUnsignedTransactionV1(user, address(4), [{
        programId, data: new Uint8Array(),
        keys: [user, ata, mint].map((a) => ({ address: a, isSigner: a === user, isWritable: a !== mint })),
      }]);
      const account = (data: Uint8Array) => ({ owner: programId, lamports: 1, data: [encodeBase64(data), "base64"] });
      const mintData = new Uint8Array(extended ? 170 : 82);
      mintData[44] = decimals ?? 0;
      mintData[45] = 1;
      if (extended) mintData[165] = 1;
      const snapshot = (addr: string, post: boolean) => {
        if (addr === mint) return decimals === undefined ? null : account(mintData);
        if (addr !== ata) return null;
        const data = new Uint8Array(extended ? 170 : 165);
        data.set(decodeBase58(mint), 0);
        data.set(decodeBase58(user), 32);
        new DataView(data.buffer).setBigUint64(64, 2_000_000n + (post ? raw : 0n), true);
        data[108] = 1;
        if (extended) data[165] = 2;
        return account(data);
      };
      // Isolated fixture. No real RPC, accounts, signing, or transaction submission.
      t.mock.method(globalThis, "fetch", async (_: string, init: RequestInit) => {
        const { method, params } = JSON.parse(String(init.body));
        assert.ok(["getMultipleAccounts", "simulateTransaction"].includes(method));
        const post = method === "simulateTransaction";
        const addresses: string[] = post ? params[1].accounts.addresses : params[0];
        const accounts = addresses.map((a) => snapshot(a, post));
        return Response.json({ result: { value: post ? { accounts, err: null } : accounts } });
      });
      const sim = await simulateTx(wire.wireBytes);
      assert.equal(sim.ok, true, sim.err ?? "");
      assert.equal(sim.tokenDeltas.length, 1);
      const td = sim.tokenDeltas[0];
      assert.equal(td.decimals, decimals);
      assert.equal(td.deltaAmount, raw);
      const d = mapTokenDelta(td);
      assert.equal(d.deltaAtomic, String(raw));
      assert.equal(d.deltaUi, Number(raw) / 10 ** (decimals ?? 0));
      assert.equal(isSliceableFungible(d), eligible);
      const plan = buildAutoSavePlan({ user, sim });
      assert.equal(plan.legsMask, !eligible ? 0 : raw < 0n ? 9 : 10);
      if (eligible) assert.equal((plan.inLeg ?? plan.outLeg)?.totalLockAtomic, "4500");
    });
  }
}

test("missing mint snapshot retains known fungible units and excludes an adjacent NFT", () => {
  const usdc = { owner: user, mint: USDC_MINT, tokenAccount: ata, program: "spl" as const,
    beforeAmount: 0n, afterAmount: 1_000_000n, deltaAmount: 1_000_000n };
  const nft = { ...usdc, mint: address(3), afterAmount: 1n, deltaAmount: 1n };
  const eligible = [usdc, nft].map(mapTokenDelta).filter(isSliceableFungible);
  assert.equal(eligible.length, 1);
  assert.equal(eligible[0].symbol, "USDC");
  assert.equal(eligible[0].deltaUi, 1);
});
