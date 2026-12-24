import type { DecodedTxSummary, SimulationResult } from "./tx-engine.ts";

export const ALTERNATE_FEE_LIMIT = 1_000_000n;

export function estimatedSwigFee(tx: DecodedTxSummary): bigint {
  return BigInt(tx.numRequiredSignatures) * 5000n + (tx.parsedV1?.config.priorityFeeLamports ?? 0n);
}

export function verifySwigFeePayer(
  tx: DecodedTxSummary, authority: string, payer: string,
  sim: Pick<SimulationResult, "ok" | "payerDeltaLamports">,
): void {
  if (tx.feePayer !== payer || !tx.signerPubkeys.includes(authority) || !tx.signerPubkeys.includes(payer)) {
    throw new Error("Swig wrapper did not retain the approved authority and fee payer");
  }
  if (payer === authority) return;
  const fee = estimatedSwigFee(tx);
  if (fee > ALTERNATE_FEE_LIMIT || (sim.ok && (sim.payerDeltaLamports === null || sim.payerDeltaLamports < -fee))) {
    throw new Error("Additional fee payer debit exceeds the displayed network fee or 0.001 SOL limit. Reject or choose the authority account.");
  }
}

export function checkAdditionalPayer(raw: DecodedTxSummary, authority: string, payer: string): void {
  if (payer !== authority && raw.staticAddresses.includes(payer)) {
    throw new Error("Additional fee payer appears in the original dApp transaction. Choose another account.");
  }
}
