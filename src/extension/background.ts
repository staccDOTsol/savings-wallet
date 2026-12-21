// Cross-browser MV3 background worker (Chrome / Brave service_worker + Firefox background.scripts).
// Uses `extApi` shim (`browser ?? chrome`), keeps decrypted vault ONLY in memory with auto-lock timer,
// queues approvals (`popup.html?approval=<id>`), validates origin + replay + app-scopes.ts!

import "../core/buffer-polyfill.ts";
import {
  EXT_BRIDGE_CHANNEL,
  EXT_STORAGE_CONNECTED_ORIGINS_KEY,
  type ApprovalKind,
  type BridgeRequest,
  type BridgeResponse,
  type PendingApproval,
  type PopupBackgroundState,
  type PopupMessage,
} from "../core/protocol.ts";
import { EncryptedVault, createChromeStorage } from "../core/vault.ts";
import {
  DEFAULT_AUTO_APPROVE_MAX_LAMPORTS,
  evaluateAutoApprove,
  loadWalletConfig,
  saveWalletConfig,
} from "../core/config.ts";
import { decodeBase64, encodeBase64 } from "../core/codec.ts";
import {
  sendAndConfirmWire,
  signMessageWithKeypair,
  signWireTransaction,
  simulateTx,
} from "../core/tx-engine.ts";
import { validateAppSessionRequest } from "../core/app-scopes.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const extApi: typeof chrome = (globalThis as any).browser ?? (globalThis as any).chrome;

const vaultStorage = createChromeStorage();
const vault = new EncryptedVault({ storage: vaultStorage });

interface PendingEntry {
  approval: PendingApproval;
  resolve: (value: BridgeResponse) => void;
  windowId?: number;
}

const pendingApprovals = new Map<string, PendingEntry>();
let autoLockTimer: ReturnType<typeof setTimeout> | null = null;
let autoLockMinutes = 15;

async function resetAutoLock(): Promise<void> {
  if (autoLockTimer) clearTimeout(autoLockTimer);
  if (!vault.isUnlocked) return;
  autoLockTimer = setTimeout(() => {
    vault.lock();
  }, autoLockMinutes * 60_000);
}

async function getConnectedOrigins(): Promise<string[]> {
  try {
    const res = await extApi.storage.local.get([EXT_STORAGE_CONNECTED_ORIGINS_KEY]);
    const list = res[EXT_STORAGE_CONNECTED_ORIGINS_KEY];
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

async function addConnectedOrigin(origin: string): Promise<void> {
  const cur = await getConnectedOrigins();
  if (!cur.includes(origin)) {
    cur.push(origin);
    await extApi.storage.local.set({ [EXT_STORAGE_CONNECTED_ORIGINS_KEY]: cur });
  }
}

async function removeConnectedOrigin(origin: string): Promise<void> {
  const cur = await getConnectedOrigins();
  await extApi.storage.local.set({
    [EXT_STORAGE_CONNECTED_ORIGINS_KEY]: cur.filter((x) => x !== origin),
  });
}

function makeApprovalId(): string {
  const buf = new Uint8Array(12);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
}

function makeReply(id: string, ok: boolean, result?: unknown, error?: string): BridgeResponse {
  return {
    channel: EXT_BRIDGE_CHANNEL,
    direction: "ext-to-page",
    id,
    ok,
    result,
    error,
  };
}

async function openApprovalWindow(approvalId: string): Promise<number | undefined> {
  const url = extApi.runtime.getURL(`popup.html?approval=${encodeURIComponent(approvalId)}`);
  try {
    const win = await extApi.windows.create({
      url,
      type: "popup",
      width: 396,
      height: 640,
      focused: true,
    });
    return win?.id;
  } catch {
    return undefined;
  }
}

function enqueueApproval(approval: PendingApproval): Promise<BridgeResponse> {
  return new Promise((resolve) => {
    const entry: PendingEntry = { approval, resolve };
    pendingApprovals.set(approval.id, entry);
    void openApprovalWindow(approval.id).then((winId) => {
      entry.windowId = winId;
    });
  });
}

async function executeApprovedAction(approval: PendingApproval): Promise<unknown> {
  const cfg = await loadWalletConfig(vaultStorage);
  if (!vault.isUnlocked) {
    throw new Error("Vault is locked — unlock Savings Wallet before approving");
  }
  await resetAutoLock();
  const active = vault.getActiveAccount();

  if (approval.kind === "connect") {
    await addConnectedOrigin(approval.origin);
    return { publicKey: active.pubkey, swigAddress: active.swigAddress ?? null };
  }

  if (approval.kind === "requestAppSession") {
    const check = validateAppSessionRequest(approval.appId ?? "", approval.origin);
    if (!check.ok) throw new Error(check.error);
    await addConnectedOrigin(approval.origin);
    return {
      approved: true,
      appId: check.scope.id,
      origin: approval.origin,
      originWarning: check.originWarning,
      scope: check.scope,
      activePubkey: active.pubkey,
      swigAddress: active.swigAddress ?? null,
    };
  }

  const keypair = vault.getActiveKeypair();

  if (approval.kind === "signMessage") {
    const msg = decodeBase64(approval.messageBase64 ?? "");
    const sig = await signMessageWithKeypair(keypair, msg);
    return { signatureBase64: encodeBase64(sig) };
  }

  const txs = (approval.txsBase64 ?? []).map((b64) => decodeBase64(b64));
  if (txs.length === 0) throw new Error("Missing transaction payload");

  if (
    approval.kind === "signTransaction" ||
    approval.kind === "signAllTransactions" ||
    approval.kind === "signTransactionV1"
  ) {
    const signed: string[] = [];
    for (const raw of txs) {
      const s = await signWireTransaction(raw, keypair);
      signed.push(encodeBase64(s));
    }
    if (approval.kind === "signTransactionV1") {
      return { signedTransactionBase64: signed[0] };
    }
    return { signedTransactionsBase64: signed };
  }

  if (approval.kind === "signAndSendTransaction" || approval.kind === "signAndSendTransactionV1") {
    const signed = await signWireTransaction(txs[0], keypair);
    const sent = await sendAndConfirmWire(signed, cfg.rpcUrl);
    return { signature: sent.signature, slot: sent.slot };
  }

  throw new Error(`Unsupported approval kind: ${approval.kind}`);
}

async function handleBridgeRequest(origin: string, req: BridgeRequest): Promise<BridgeResponse> {
  if (!origin || !/^https?:\/\//i.test(origin)) {
    return makeReply(req.id, false, undefined, "Invalid sender origin");
  }

  if (req.method === "getStatus") {
    const hasVault = await vault.exists();
    const preview = await vault.getPublicPreview();
    const origins = await getConnectedOrigins();
    return makeReply(req.id, true, {
      hasVault,
      unlocked: vault.isUnlocked,
      connected: origins.includes(origin),
      activePubkey: vault.isUnlocked ? vault.getActiveAccount().pubkey : preview?.activePubkey ?? null,
    });
  }

  if (req.method === "disconnect") {
    await removeConnectedOrigin(origin);
    return makeReply(req.id, true, { disconnected: true });
  }

  if (req.method === "connect") {
    const origins = await getConnectedOrigins();
    if (origins.includes(origin) && vault.isUnlocked) {
      return makeReply(req.id, true, {
        publicKey: vault.getActiveAccount().pubkey,
        swigAddress: vault.getActiveAccount().swigAddress ?? null,
      });
    }
    if (req.params?.onlyIfTrusted) {
      return makeReply(req.id, false, undefined, "Origin not trusted or vault locked");
    }
    return enqueueApproval({
      id: makeApprovalId(),
      kind: "connect",
      origin,
      createdAt: Date.now(),
    }).then((res) => ({ ...res, id: req.id }));
  }

  if (req.method === "requestAppSession") {
    const appId = String(req.params?.appId ?? "");
    const check = validateAppSessionRequest(appId, origin);
    if (!check.ok) {
      return makeReply(req.id, false, undefined, check.error);
    }
    return enqueueApproval({
      id: makeApprovalId(),
      kind: "requestAppSession",
      origin,
      createdAt: Date.now(),
      appId: check.scope.id,
    }).then((res) => ({ ...res, id: req.id }));
  }

  // All signing methods require an already-connected origin!
  const origins = await getConnectedOrigins();
  if (!origins.includes(origin)) {
    return makeReply(req.id, false, undefined, "Origin not connected — call connect() first");
  }

  const kind = req.method as ApprovalKind;
  const approval: PendingApproval = {
    id: makeApprovalId(),
    kind,
    origin,
    createdAt: Date.now(),
  };

  if (kind === "signMessage") {
    if (!req.params?.messageBase64) return makeReply(req.id, false, undefined, "Missing messageBase64");
    approval.messageBase64 = req.params.messageBase64;
  } else if (kind === "signAllTransactions") {
    if (!Array.isArray(req.params?.txsBase64) || req.params.txsBase64.length === 0) {
      return makeReply(req.id, false, undefined, "Missing txsBase64");
    }
    approval.txsBase64 = req.params.txsBase64;
  } else {
    const b64 = req.params?.txBase64 ?? req.params?.txsBase64?.[0];
    if (!b64) return makeReply(req.id, false, undefined, "Missing txBase64");
    approval.txsBase64 = [b64];
  }

  // Sim-gated Backpack-style auto-approve for tx signing (NEVER skips simulateTx!).
  const isTxSign =
    kind === "signTransaction" ||
    kind === "signAllTransactions" ||
    kind === "signAndSendTransaction" ||
    kind === "signTransactionV1" ||
    kind === "signAndSendTransactionV1";
  if (isTxSign && vault.isUnlocked && approval.txsBase64?.length) {
    const cfg = await loadWalletConfig(vaultStorage);
    const ruleActive = Boolean(cfg.autoApproveGlobal || cfg.autoApproveOrigins[origin]?.enabled);
    if (ruleActive) {
      const swigAddress = vault.getActiveAccount().swigAddress;
      let allPass = true;
      for (const b64 of approval.txsBase64) {
        const sim = await simulateTx(decodeBase64(b64), { rpcUrl: cfg.rpcUrl, swigAddress });
        const verdict = evaluateAutoApprove(cfg, origin, sim);
        if (!verdict.allow) {
          allPass = false;
          break;
        }
      }
      if (allPass) {
        try {
          const result = await executeApprovedAction(approval);
          return makeReply(req.id, true, result);
        } catch (e) {
          return makeReply(req.id, false, undefined, e instanceof Error ? e.message : "Auto-approve execution failed");
        }
      }
    }
  }

  return enqueueApproval(approval).then((res) => ({ ...res, id: req.id }));
}

async function getBackgroundState(): Promise<PopupBackgroundState> {
  const hasVault = await vault.exists();
  const preview = await vault.getPublicPreview();
  const cfg = await loadWalletConfig(vaultStorage);
  autoLockMinutes = cfg.autoLockMinutes;
  const origins = await getConnectedOrigins();
  return {
    hasVault,
    unlocked: vault.isUnlocked,
    activePubkey: vault.isUnlocked ? vault.getActiveAccount().pubkey : preview?.activePubkey ?? null,
    activeSwigAddress: vault.isUnlocked ? vault.getActiveAccount().swigAddress ?? null : null,
    pendingCount: pendingApprovals.size,
    pendingApprovals: Array.from(pendingApprovals.values()).map((e) => e.approval),
    connectedOrigins: origins,
    rpcUrl: cfg.rpcUrl,
    autoLockMinutes: cfg.autoLockMinutes,
    autoApproveGlobal: cfg.autoApproveGlobal,
    autoApproveOrigins: cfg.autoApproveOrigins,
  };
}

async function handlePopupMessage(msg: PopupMessage): Promise<unknown> {
  switch (msg.type) {
    case "swig:getState":
      return getBackgroundState();
    case "swig:unlock":
      await vault.unlock(msg.password);
      await resetAutoLock();
      return getBackgroundState();
    case "swig:lock":
      vault.lock();
      if (autoLockTimer) clearTimeout(autoLockTimer);
      return getBackgroundState();
    case "swig:vaultUpdated":
      // Vault modified by popup UI — clear stale memory if locked
      if (vault.isUnlocked) vault.lock();
      return getBackgroundState();
    case "swig:setAutoLock": {
      const cfg = await loadWalletConfig(vaultStorage);
      cfg.autoLockMinutes = Math.max(1, Math.min(120, Math.floor(msg.minutes)));
      autoLockMinutes = cfg.autoLockMinutes;
      await saveWalletConfig(cfg, vaultStorage);
      await resetAutoLock();
      return getBackgroundState();
    }
    case "swig:getApproval": {
      const entry = pendingApprovals.get(msg.id);
      return entry ? { ok: true, approval: entry.approval } : { ok: false, approval: null };
    }
    case "swig:setAutoApprove": {
      const cfg = await loadWalletConfig(vaultStorage);
      if (msg.global) {
        cfg.autoApproveGlobal = Boolean(msg.enabled);
      } else if (msg.origin) {
        if (msg.enabled) {
          cfg.autoApproveOrigins[msg.origin] = {
            enabled: true,
            maxLamportsPerTx: msg.maxLamportsPerTx ?? DEFAULT_AUTO_APPROVE_MAX_LAMPORTS,
            enabledAt: Date.now(),
          };
        } else {
          delete cfg.autoApproveOrigins[msg.origin];
        }
      }
      await saveWalletConfig(cfg, vaultStorage);
      return getBackgroundState();
    }
    case "swig:clearAutoApprove": {
      const cfg = await loadWalletConfig(vaultStorage);
      if (msg.origin) {
        delete cfg.autoApproveOrigins[msg.origin];
      } else {
        cfg.autoApproveGlobal = false;
        cfg.autoApproveOrigins = {};
      }
      await saveWalletConfig(cfg, vaultStorage);
      return getBackgroundState();
    }
    case "swig:resolveApproval": {
      const entry = pendingApprovals.get(msg.id);
      if (!entry) {
        return { ok: false, error: "Approval not found or already resolved (replay blocked)" };
      }
      if (!msg.approved) {
        pendingApprovals.delete(msg.id);
        entry.resolve(makeReply(msg.id, false, undefined, msg.error || "Rejected by user"));
        return { ok: true };
      }
      // Keep approval pending if vault is locked so popup can unlock & retry in place!
      if (!vault.isUnlocked) {
        return {
          ok: false,
          locked: true,
          error: "Vault is locked — enter password below to unlock & approve",
        };
      }
      // Delete immediately BEFORE async signing to block double-submit/replay attacks!
      pendingApprovals.delete(msg.id);
      try {
        if (msg.enableAutoApprove && entry.approval.origin) {
          const cfg = await loadWalletConfig(vaultStorage);
          cfg.autoApproveOrigins[entry.approval.origin] = {
            enabled: true,
            maxLamportsPerTx: msg.autoApproveMaxLamports ?? DEFAULT_AUTO_APPROVE_MAX_LAMPORTS,
            enabledAt: Date.now(),
          };
          await saveWalletConfig(cfg, vaultStorage);
        }
        const result = await executeApprovedAction(entry.approval);
        entry.resolve(makeReply(msg.id, true, result));
        return { ok: true, result };
      } catch (e) {
        const errMsg = e instanceof Error ? e.message : "Action failed";
        entry.resolve(makeReply(msg.id, false, undefined, errMsg));
        return { ok: false, error: errMsg };
      }
    }
    case "swig:signAndSendWire": {
      if (!vault.isUnlocked) {
        return { ok: false, locked: true, error: "Vault is locked — unlock before signing" };
      }
      const cfg = await loadWalletConfig(vaultStorage);
      const kp = vault.getActiveKeypair();
      const signed = await signWireTransaction(decodeBase64(msg.wireBase64), kp);
      const sent = await sendAndConfirmWire(signed, cfg.rpcUrl);
      await resetAutoLock();
      return { ok: true, signature: sent.signature, slot: sent.slot };
    }
    default:
      throw new Error("Unknown popup message");
  }
}

// Reject closing a popup silently without resolving pending requests
extApi.windows?.onRemoved?.addListener((windowId: number) => {
  for (const [id, entry] of pendingApprovals.entries()) {
    if (entry.windowId === windowId) {
      pendingApprovals.delete(id);
      entry.resolve(makeReply(id, false, undefined, "Approval window closed"));
    }
  }
});

extApi.runtime.onMessage.addListener((message: unknown, sender: chrome.runtime.MessageSender, sendResponse: (r: unknown) => void) => {
  const m = message as ({ type?: "swig:bridge"; origin?: string; request?: BridgeRequest } | PopupMessage);
  if (m && "type" in m && m.type === "swig:bridge" && "request" in m && m.request) {
    // Prefer browser-verified sender.origin / sender.url origin over untrusted payload string!
    let verifiedOrigin = "";
    if (sender?.origin) verifiedOrigin = sender.origin;
    else if (sender?.url) {
      try {
        verifiedOrigin = new URL(sender.url).origin;
      } catch {
        verifiedOrigin = "";
      }
    }
    if (!verifiedOrigin || (m.origin && m.origin !== verifiedOrigin)) {
      sendResponse(makeReply(m.request.id, false, undefined, "Origin spoof detected and rejected"));
      return true;
    }
    void handleBridgeRequest(verifiedOrigin, m.request).then(sendResponse);
    return true;
  }

  // Only allow extension popup / internal pages to invoke swig:* control messages!
  if (sender?.id && sender.id !== extApi.runtime.id) {
    sendResponse({ ok: false, error: "Unauthorized sender" });
    return true;
  }

  if (typeof m?.type === "string" && m.type.startsWith("swig:") && m.type !== "swig:bridge") {
    void handlePopupMessage(m as PopupMessage)
      .then((res) => sendResponse(res))
      .catch((e) => sendResponse({ ok: false, error: e instanceof Error ? e.message : String(e) }));
    return true;
  }
  return false;
});
