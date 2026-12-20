// Honest Squads Smart Account (SMRTzfY6…) mainnet read-only inspector.
// Note: @sqds/smart-account-core requires @solana/kit ^8.6.0 which conflicts with
// @swig-wallet/classic 3.0.0 (@solana/kit ^2.1.0), so we verify live mainnet program
// state & account ownership via RPC with zero guessed layouts and zero fake write txs.

import { DEFAULT_RPC_URL, SQUADS_SMART_ACCOUNT_PROGRAM_ID, isValidPubkey } from "./codec.ts";

export { SQUADS_SMART_ACCOUNT_PROGRAM_ID };
export const SQUADS_DOCS_URL = "https://docs.squads.so/";

export interface SquadsProgramStatus {
  programId: string;
  live: boolean;
  executable: boolean;
  lamports: number;
  space: number;
  slot: number;
  docsUrl: string;
  writeMode: "read-only-inspector";
  note: string;
}

export interface SquadsAccountInspection {
  address: string;
  exists: boolean;
  isSquadsOwned: boolean;
  owner: string | null;
  lamports: number;
  dataLength: number;
  discriminatorHex: string | null;
  slot: number;
  docsUrl: string;
  explorerUrl: string;
}

async function rpcPost<T>(rpcUrl: string, method: string, params: unknown[]): Promise<T> {
  const res = await fetch(rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const json = (await res.json()) as { result?: T; error?: { message?: string } };
  if (!res.ok || json.error) {
    throw new Error(json.error?.message || `RPC ${method} failed (${res.status})`);
  }
  return json.result as T;
}

export async function checkSquadsProgram(rpcUrl: string = DEFAULT_RPC_URL): Promise<SquadsProgramStatus> {
  const res = await rpcPost<{
    context: { slot: number };
    value: { executable: boolean; lamports: number; space: number; owner: string } | null;
  }>(rpcUrl, "getAccountInfo", [
    SQUADS_SMART_ACCOUNT_PROGRAM_ID,
    { encoding: "base64", dataSlice: { offset: 0, length: 0 } },
  ]);
  const v = res?.value;
  return {
    programId: SQUADS_SMART_ACCOUNT_PROGRAM_ID,
    live: Boolean(v?.executable),
    executable: Boolean(v?.executable),
    lamports: v?.lamports ?? 0,
    space: v?.space ?? 0,
    slot: res?.context?.slot ?? 0,
    docsUrl: SQUADS_DOCS_URL,
    writeMode: "read-only-inspector",
    note: "Read-only mainnet inspector (no write tx builder bundled to avoid @solana/kit v2/v8 conflict with Swig 3.0.0).",
  };
}

export async function inspectSquadsAccount(
  address: string,
  rpcUrl: string = DEFAULT_RPC_URL,
): Promise<SquadsAccountInspection> {
  if (!isValidPubkey(address)) throw new Error("Invalid Solana address");
  const res = await rpcPost<{
    context: { slot: number };
    value: { data: [string, string]; owner: string; lamports: number; space?: number } | null;
  }>(rpcUrl, "getAccountInfo", [
    address,
    { encoding: "base64", dataSlice: { offset: 0, length: 16 } },
  ]);
  const v = res?.value;
  let discriminatorHex: string | null = null;
  if (v?.data?.[0]) {
    try {
      const bin = atob(v.data[0]);
      const sliceLen = Math.min(8, bin.length);
      discriminatorHex = Array.from({ length: sliceLen }, (_, i) =>
        bin.charCodeAt(i).toString(16).padStart(2, "0"),
      ).join("");
    } catch {
      discriminatorHex = null;
    }
  }
  return {
    address,
    exists: Boolean(v),
    isSquadsOwned: v?.owner === SQUADS_SMART_ACCOUNT_PROGRAM_ID,
    owner: v?.owner ?? null,
    lamports: v?.lamports ?? 0,
    dataLength: v?.space ?? 0,
    discriminatorHex,
    slot: res?.context?.slot ?? 0,
    docsUrl: SQUADS_DOCS_URL,
    explorerUrl: `https://solscan.io/account/${address}`,
  };
}
