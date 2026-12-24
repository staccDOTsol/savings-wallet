// Shared browser extension message protocol + storage keys for:
//   inpage.ts (Wallet Standard "Savings Wallet") <-> content.ts <-> background.ts <-> popup.html?approval=<id>

export const EXT_BRIDGE_CHANNEL = "swig-lping-wallet-v1";
export const EXT_WALLET_NAME = "Savings Wallet";
export const BRIDGE_TIMEOUT_MS = 180_000;
export const EXT_STORAGE_SESSION_KEY = "swig_lping_unlocked_session"; // chrome.storage.session / memory only
export const EXT_STORAGE_CONNECTED_ORIGINS_KEY = "swig_lping_origins_v1";
export const EXT_STORAGE_APPROVALS_KEY = "swig_lping_approvals_v1";

export type ApprovalKind =
  | "connect"
  | "signMessage"
  | "signTransaction"
  | "signAllTransactions"
  | "signAndSendTransaction"
  | "signTransactionV1"
  | "signAndSendTransactionV1"
  | "requestAppSession";

export interface PendingApproval {
  id: string;
  kind: ApprovalKind;
  origin: string;
  createdAt: number;
  expectedAccount?: string;
  expectedPayer?: string;
  internalTrade?: true;
  /** First-party request to return the exact approved outer message for ephemeral co-signing. */
  returnForCosign?: true;
  /** Base64 wire transactions (1+ for signAllTransactions) */
  txsBase64?: string[];
  /** Base64 message bytes for signMessage */
  messageBase64?: string;
  /** App ID requested for scoped Swig session key preset */
  appId?: string;
}

export function withinBridgeTimeout(createdAt: number, now: number): boolean {
  const age = now - createdAt;
  return age >= 0 && age < BRIDGE_TIMEOUT_MS;
}

/** A popup must still correspond to the same live, unexpired connection request. */
export function currentConnection(
  shown: Pick<PendingApproval, "id" | "origin" | "createdAt">,
  queued: PendingApproval | undefined | null,
  now: number,
): boolean {
  return queued?.kind === "connect" && queued.id === shown.id && queued.origin === shown.origin &&
    queued.createdAt === shown.createdAt && withinBridgeTimeout(shown.createdAt, now);
}

export interface BridgeRequest {
  channel: typeof EXT_BRIDGE_CHANNEL;
  direction: "page-to-ext";
  id: string;
  method:
    | "connect"
    | "disconnect"
    | "getStatus"
    | "signMessage"
    | "signTransaction"
    | "signAllTransactions"
    | "signAndSendTransaction"
    | "signTransactionV1"
    | "signAndSendTransactionV1"
    | "requestAppSession";
  params?: {
    onlyIfTrusted?: boolean;
    expectedAccount?: string;
    messageBase64?: string;
    txBase64?: string;
    txsBase64?: string[];
    returnForCosign?: true;
    appId?: string;
  };
}

export interface BridgeResponse {
  channel: typeof EXT_BRIDGE_CHANNEL;
  direction: "ext-to-page";
  id: string;
  ok: boolean;
  result?: unknown;
  error?: string;
}

import type { AutoApproveRule } from "./config.ts";

export type PopupMessage =
  | { type: "swig:getState" }
  | { type: "swig:unlock"; password: string }
  | { type: "swig:lock" }
  | { type: "swig:getApproval"; id: string }
  | {
      type: "swig:resolveApproval";
      id: string;
      approved: boolean;
      error?: string;
      enableAutoApprove?: boolean;
      autoApproveMaxLamports?: string;
      autoSave?: boolean;
      autoSaveInBps?: number;
      feePayerPubkey?: string;
      replacementId?: string;
    }
  | { type: "swig:setAutoLock"; minutes: number }
  | {
      type: "swig:setAutoApprove";
      origin?: string;
      global?: boolean;
      enabled: boolean;
      maxLamportsPerTx?: string;
    }
  | { type: "swig:clearAutoApprove"; origin?: string }
  | { type: "swig:setCaLinks"; enabled: boolean }
  | { type: "swig:checkMints"; addresses: string[] }
  | { type: "swig:tokenIntel"; mint?: string; symbol?: string }
  | { type: "swig:quickQuote"; outputMint: string; amountLamports: string }
  | { type: "swig:quickTrade"; outputMint: string; amountLamports: string; inBps?: number }
  | { type: "swig:signAndSendWire"; wireBase64: string }
  | {
      type: "swig:setSignerMode";
      mode: "swig" | "eoa";
      swigAddress?: string | null;
      swigWalletAddress?: string | null;
      roleId?: number;
    }
  | { type: "swig:vaultUpdated" }
  | { type: "swig:reloadVault" };

export interface PopupBackgroundState {
  hasVault: boolean;
  unlocked: boolean;
  activePubkey: string | null;
  feePayerOptions?: Array<{ pubkey: string; label: string }>;
  activeSwigAddress: string | null;
  pendingCount: number;
  pendingApprovals: PendingApproval[];
  connectedOrigins: string[];
  rpcUrl: string;
  autoLockMinutes: number;
  autoApproveGlobal: boolean;
  autoApproveOrigins: Record<string, AutoApproveRule>;
  signerMode?: "swig" | "eoa";
  swigWalletAddress?: string | null;
  caLinksEnabled?: boolean;
}

export interface TokenIntelItem {
  mint: string;
  symbol: string;
  name: string;
  logoUrl: string | null;
  priceUsd: number | null;
  change5m: number | null;
  change1h: number | null;
  change6h: number | null;
  change24h: number | null;
  liquidityUsd: number | null;
  volume24h: number | null;
  marketCap: number | null;
  fdv: number | null;
  buys24h: number | null;
  sells24h: number | null;
  pairCreatedAt: number | null;
  dexId: string | null;
  pairAddress: string | null;
  dexScreenerUrl: string | null;
  tradeUrl: string;
  solscanUrl: string;
  chartPoints: number[];
  chartSource: "gecko-24h" | "deltas" | "none";
}

export interface TokenIntelResponse {
  ok: boolean;
  query: string;
  kind: "mint" | "symbol";
  accountKind?: "mint" | "wallet" | "program";
  solBalance?: number | null;
  items: TokenIntelItem[];
  error?: string;
}
