import { decodeBase58 } from "./codec.ts";

export const RECONNECT = "Savings Wallet account changed or does not match. Reconnect and try again.";

export interface RequestedAccount {
  address: string;
  publicKey?: Uint8Array;
}

// Check the whole batch before the first request can open a window or send anything.
export function checkAccounts(
  address: string | undefined,
  inputs: readonly { account?: RequestedAccount }[],
): string {
  if (!address) throw new Error("Connect Savings Wallet first");
  if (!inputs.length) throw new Error("Missing signing input");
  const expected = decodeBase58(address, 32);
  for (const input of inputs) {
    const account = input?.account;
    if (!account || account.address !== address) throw new Error(RECONNECT);
    const key = account.publicKey;
    if (key !== undefined && (!(key instanceof Uint8Array) || key.length !== expected.length ||
      !expected.every((byte, index) => byte === key[index]))) throw new Error(RECONNECT);
  }
  return address;
}

export interface SignerSelection {
  mode: "swig" | "eoa";
  swigWalletAddress?: string | null;
}

export function connectedAddress(mode: SignerSelection, payer: string | null | undefined) {
  return mode.mode === "swig" && mode.swigWalletAddress ? mode.swigWalletAddress : payer;
}

export function checkSigner(
  expected: string | undefined,
  mode: SignerSelection,
  payer: string | null | undefined,
  message: boolean,
): void {
  if (!expected || !payer || expected !== connectedAddress(mode, payer)) throw new Error(RECONNECT);
  // An EOA signature cannot authenticate the address of a smart wallet.
  if (message && expected !== payer) throw new Error("Select your EOA and reconnect to sign messages.");
}

// The caller-supplied account must also agree with the wire transaction.
// A prewrapped Swig instruction is signed by the active authority.
export function checkTransactionAccount(
  expected: string | undefined,
  payer: string | undefined,
  summary: { signerPubkeys: string[]; staticAddresses: string[]; programIds: string[] },
  swigProgram: string,
): void {
  if (!expected || !payer) throw new Error(RECONNECT);
  if (expected !== payer && summary.programIds.includes(swigProgram)) {
    if (!summary.signerPubkeys.includes(payer) || !summary.staticAddresses.includes(expected)) {
      throw new Error(RECONNECT);
    }
    return;
  }
  if (!summary.signerPubkeys.includes(expected)) throw new Error(RECONNECT);
}
