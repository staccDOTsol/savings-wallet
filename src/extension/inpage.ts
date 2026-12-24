// Wallet Standard "Swig LPING" provider injected into page MAIN world.
// Advertises native SIMD-0385 TransactionV1 (0x81) signing:
//   - solana:signTransactionV1
//   - solana:signAndSendTransactionV1
// Plus standard:connect/disconnect/events, solana:signMessage/signTransaction/signAllTransactions/signAndSendTransaction
// and window.swigLping (including requestAppSession(appId)).

import {
  BRIDGE_TIMEOUT_MS,
  EXT_BRIDGE_CHANNEL,
  EXT_WALLET_NAME,
  type BridgeRequest,
  type BridgeResponse,
} from "../core/protocol.ts";
import { checkAccounts, RECONNECT, type RequestedAccount } from "../core/account-binding.ts";
import { decodeBase58, decodeBase64, encodeBase64 } from "../core/codec.ts";

const WALLET_ICON_DATA_URI =
  "data:image/svg+xml;base64," +
  btoa(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#0A0D12"/><path d="M18 22h28l-6 10H24l-6-10zm4 14h24l-4 10H26l-4-10z" fill="#A3E635"/><circle cx="46" cy="18" r="5" fill="#BEF264"/></svg>`,
  );

type EventListenerMap = {
  change: Set<(props: { accounts?: readonly WalletAccountObj[] }) => void>;
};

interface WalletAccountObj {
  readonly address: string;
  readonly publicKey: Uint8Array;
  readonly chains: readonly string[];
  readonly features: readonly string[];
}

const pending = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
let reqCounter = 0;

function sendBridge(method: BridgeRequest["method"], params?: BridgeRequest["params"]): Promise<unknown> {
  const id = `swig-${Date.now()}-${++reqCounter}`;
  const msg: BridgeRequest = {
    channel: EXT_BRIDGE_CHANNEL,
    direction: "page-to-ext",
    id,
    method,
    params,
  };
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      pending.delete(id);
      reject(new Error(`Savings Wallet request timed out (${method})`));
    }, BRIDGE_TIMEOUT_MS);
    pending.set(id, {
      resolve: (v) => {
        window.clearTimeout(timer);
        resolve(v);
      },
      reject: (e) => {
        window.clearTimeout(timer);
        reject(e);
      },
    });
    window.postMessage(msg, window.location.origin);
  });
}

window.addEventListener("message", (event: MessageEvent) => {
  if (event.source !== window || event.origin !== window.location.origin) return;
  const data = event.data as BridgeResponse | undefined;
  if (!data || data.channel !== EXT_BRIDGE_CHANNEL || data.direction !== "ext-to-page") return;
  const entry = pending.get(data.id);
  if (!entry) return;
  pending.delete(data.id);
  if (data.ok) entry.resolve(data.result);
  else entry.reject(new Error(data.error || "Savings Wallet request rejected"));
});

const SUPPORTED_CHAINS = ["solana:mainnet", "solana:devnet"] as const;
const SUPPORTED_FEATURES = [
  "standard:connect",
  "standard:disconnect",
  "standard:events",
  "solana:signMessage",
  "solana:signTransaction",
  "solana:signAllTransactions",
  "solana:signAndSendTransaction",
  "solana:signTransactionV1",
  "solana:signAndSendTransactionV1",
  "swig:signForCosignV1",
] as const;

let connectedAccounts: readonly WalletAccountObj[] = Object.freeze([]);
let connectionEpoch = 0;
type TxInput = { transaction: Uint8Array; account?: RequestedAccount };
type MessageInput = { message: Uint8Array; account?: RequestedAccount };

function preflight(inputs: readonly { account?: RequestedAccount }[]) {
  const epoch = connectionEpoch;
  const address = checkAccounts(connectedAccounts[0]?.address, inputs);
  return () => {
    if (epoch !== connectionEpoch || connectedAccounts[0]?.address !== address) throw new Error(RECONNECT);
    return address;
  };
}
const listeners: EventListenerMap = { change: new Set() };

function makeAccount(address: string): WalletAccountObj {
  return Object.freeze({
    address,
    get publicKey() { return decodeBase58(address, 32); },
    chains: SUPPORTED_CHAINS,
    features: SUPPORTED_FEATURES,
  });
}

function emitChange(): void {
  for (const fn of listeners.change) {
    try {
      fn({ accounts: connectedAccounts });
    } catch {
      // ignore listener errors
    }
  }
}

async function connectFn(opts?: { silent?: boolean; onlyIfTrusted?: boolean }) {
  const epoch = ++connectionEpoch;
  const res = (await sendBridge("connect", {
    onlyIfTrusted: Boolean(opts?.silent || opts?.onlyIfTrusted),
  })) as { publicKey: string };
  if (!res?.publicKey) throw new Error("Savings Wallet did not return a public key");
  if (epoch !== connectionEpoch) throw new Error(RECONNECT);
  connectedAccounts = Object.freeze([makeAccount(res.publicKey)]);
  emitChange();
  return { accounts: connectedAccounts };
}

async function disconnectFn() {
  ++connectionEpoch;
  connectedAccounts = Object.freeze([]);
  emitChange();
  await sendBridge("disconnect").catch(() => {});
}

async function signMessageFn(...inputs: MessageInput[]) {
  const boundAddress = preflight(inputs);
  const results = [];
  for (const input of inputs) {
    const res = (await sendBridge("signMessage", {
      messageBase64: encodeBase64(input.message),
      expectedAccount: boundAddress(),
    })) as { signatureBase64: string };
    results.push({
      signedMessage: input.message,
      signature: decodeBase64(res.signatureBase64),
    });
  }
  return results;
}

async function signTxV1Fn(input: TxInput) {
  const boundAddress = preflight([input]);
  const res = (await sendBridge("signTransactionV1", {
    txBase64: encodeBase64(input.transaction),
    expectedAccount: boundAddress(),
  })) as { signedTransactionBase64: string };
  return { signedTransaction: decodeBase64(res.signedTransactionBase64) };
}

async function signForCosignV1Fn(input: TxInput) {
  const boundAddress = preflight([input]);
  const res = (await sendBridge("signTransactionV1", {
    txBase64: encodeBase64(input.transaction),
    expectedAccount: boundAddress(),
    returnForCosign: true,
  })) as { signedTransactionBase64: string };
  boundAddress();
  return { signedTransaction: decodeBase64(res.signedTransactionBase64) };
}

async function signAndSendTxV1Fn(input: TxInput) {
  const boundAddress = preflight([input]);
  const res = (await sendBridge("signAndSendTransactionV1", {
    txBase64: encodeBase64(input.transaction),
    expectedAccount: boundAddress(),
  })) as { signature: string };
  return { signature: res.signature };
}

async function signTxStandardFn(...inputs: TxInput[]) {
  const boundAddress = preflight(inputs);
  const txs = inputs.map((i) => encodeBase64(i.transaction));
  const res = (await sendBridge(txs.length > 1 ? "signAllTransactions" : "signTransaction", {
    txBase64: txs[0],
    txsBase64: txs,
    expectedAccount: boundAddress(),
  })) as { signedTransactionsBase64: string[] };
  return res.signedTransactionsBase64.map((b64) => ({
    signedTransaction: decodeBase64(b64),
  }));
}

async function signAndSendTxStandardFn(...inputs: TxInput[]) {
  const boundAddress = preflight(inputs);
  const out = [];
  for (const i of inputs) {
    const res = (await sendBridge("signAndSendTransaction", {
      txBase64: encodeBase64(i.transaction),
      expectedAccount: boundAddress(),
    })) as { signature: string };
    out.push({ signature: decodeBase58(res.signature) });
  }
  return out;
}

const swigWalletStandard = {
  version: "1.0.0" as const,
  name: EXT_WALLET_NAME,
  icon: WALLET_ICON_DATA_URI,
  chains: SUPPORTED_CHAINS,
  get accounts() {
    return connectedAccounts;
  },
  features: {
    "standard:connect": {
      version: "1.0.0" as const,
      connect: connectFn,
    },
    "standard:disconnect": {
      version: "1.0.0" as const,
      disconnect: disconnectFn,
    },
    "standard:events": {
      version: "1.0.0" as const,
      on: (event: "change", listener: (props: { accounts?: readonly WalletAccountObj[] }) => void) => {
        if (event === "change") listeners.change.add(listener);
        return () => listeners.change.delete(listener);
      },
    },
    "solana:signMessage": {
      version: "1.0.0" as const,
      signMessage: signMessageFn,
    },
    "solana:signTransaction": {
      version: "1.0.0" as const,
      supportedTransactionVersions: ["legacy", 0, 1] as const,
      signTransaction: signTxStandardFn,
    },
    "solana:signAllTransactions": {
      version: "1.0.0" as const,
      supportedTransactionVersions: ["legacy", 0, 1] as const,
      signAllTransactions: async (inputs: TxInput[]) =>
        signTxStandardFn(...inputs),
    },
    "solana:signAndSendTransaction": {
      version: "1.0.0" as const,
      supportedTransactionVersions: ["legacy", 0, 1] as const,
      signAndSendTransaction: signAndSendTxStandardFn,
    },
    "solana:signTransactionV1": {
      version: "1.0.0" as const,
      supportedTransactionVersions: [1] as const,
      signTransactionV1: signTxV1Fn,
    },
    "swig:signForCosignV1": {
      version: "1.0.0" as const,
      supportedTransactionVersions: [1] as const,
      signForCosignV1: signForCosignV1Fn,
    },
    "solana:signAndSendTransactionV1": {
      version: "1.0.0" as const,
      supportedTransactionVersions: [1] as const,
      signAndSendTransactionV1: signAndSendTxV1Fn,
    },
  },
};

// Register via Wallet Standard lifecycle (both events for full compatibility).
function registerWithApp(api: { register?: (...wallets: unknown[]) => void } | undefined): void {
  if (api && typeof api.register === "function") {
    try {
      api.register(swigWalletStandard);
    } catch {
      // ignore duplicate registrations
    }
  }
}

window.addEventListener("wallet-standard:app-ready", (event: Event) => {
  const detail = (event as CustomEvent<{ register?: (...wallets: unknown[]) => void }>).detail;
  registerWithApp(detail);
});

try {
  window.dispatchEvent(
    new CustomEvent("wallet-standard:register-wallet", {
      detail: (api: { register?: (...wallets: unknown[]) => void }) => registerWithApp(api),
    }),
  );
} catch {
  // ignore older environments
}

// Legacy/convenience helper object: window.swigLping
const helper = {
  isSwigLping: true,
  name: EXT_WALLET_NAME,
  supportsV1: true,
  connect: async (opts?: { onlyIfTrusted?: boolean }) => {
    const r = await connectFn(opts);
    return { publicKey: r.accounts[0]?.address };
  },
  disconnect: disconnectFn,
  signMessage: async (message: Uint8Array) => {
    const [r] = await signMessageFn({ message, account: connectedAccounts[0] });
    return r;
  },
  // Only the legacy helper accepts an omitted account. Pin it to this connection.
  signTransactionV1: (input: TxInput) => signTxV1Fn({ account: connectedAccounts[0], ...input }),
  signAndSendTransactionV1: (input: TxInput) => signAndSendTxV1Fn({ account: connectedAccounts[0], ...input }),
  requestAppSession: async (appId: string) => {
    return sendBridge("requestAppSession", { appId });
  },
  getStatus: async () => sendBridge("getStatus"),
  walletStandard: swigWalletStandard,
};

try {
  Object.defineProperty(window, "swigLping", {
    value: helper,
    writable: false,
    configurable: true,
  });
} catch {
  (window as unknown as { swigLping?: typeof helper }).swigLping = helper;
}
