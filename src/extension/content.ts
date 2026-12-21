// Content script bridging page window.postMessage <-> extension background script.
// Uses unified `extApi` shim for Chrome, Brave, AND Firefox MV3 compatibility.
// Strictly verifies event.source === window AND event.origin === window.location.origin.

import { EXT_BRIDGE_CHANNEL, type BridgeRequest, type BridgeResponse } from "../core/protocol.ts";
import { initCaLinkifier } from "./ca-linkifier.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const extApi: typeof chrome = (globalThis as any).browser ?? (globalThis as any).chrome;

const ALLOWED_METHODS = new Set<BridgeRequest["method"]>([
  "connect",
  "disconnect",
  "getStatus",
  "signMessage",
  "signTransaction",
  "signAllTransactions",
  "signAndSendTransaction",
  "signTransactionV1",
  "signAndSendTransactionV1",
  "requestAppSession",
]);

function injectInpageScript(): void {
  try {
    if (!/^https?:$/i.test(window.location.protocol)) return;
    const root = document.head || document.documentElement;
    if (!root) return;
    const s = document.createElement("script");
    s.src = extApi.runtime.getURL("inpage.js");
    s.async = false;
    s.onload = () => s.remove();
    root.insertBefore(s, root.firstChild);
  } catch {
    // ignore restricted pages (chrome://, about:, etc.)
  }
}

if (document.documentElement) {
  injectInpageScript();
} else {
  document.addEventListener("DOMContentLoaded", injectInpageScript, { once: true });
}

initCaLinkifier();

window.addEventListener("message", (event: MessageEvent) => {
  // Reject cross-frame, cross-origin, and spoofed extension messages
  if (event.source !== window) return;
  if (event.origin !== window.location.origin) return;
  const data = event.data as BridgeRequest | undefined;
  if (!data || data.channel !== EXT_BRIDGE_CHANNEL || data.direction !== "page-to-ext") return;
  if (typeof data.id !== "string" || !data.id || !ALLOWED_METHODS.has(data.method)) return;

  try {
    extApi.runtime.sendMessage(
      {
        type: "swig:bridge",
        origin: window.location.origin,
        request: data,
      },
      (resp: BridgeResponse | undefined) => {
        const lastErr = extApi.runtime.lastError;
        const reply: BridgeResponse = lastErr
          ? {
              channel: EXT_BRIDGE_CHANNEL,
              direction: "ext-to-page",
              id: data.id,
              ok: false,
              error: /invalidated/i.test(lastErr.message ?? "")
                ? "Savings Wallet reloaded — refresh this tab (⌘R)"
                : lastErr.message || "Extension background unreachable",
            }
          : resp ?? {
              channel: EXT_BRIDGE_CHANNEL,
              direction: "ext-to-page",
              id: data.id,
              ok: false,
              error: "Empty extension response",
            };
        window.postMessage(reply, window.location.origin);
      },
    );
  } catch (err) {
    window.postMessage(
      {
        channel: EXT_BRIDGE_CHANNEL,
        direction: "ext-to-page",
        id: data.id,
        ok: false,
        error:
          err instanceof Error && /invalidated/i.test(err.message)
            ? "Savings Wallet reloaded — refresh this tab (⌘R)"
            : "Extension context unreachable — refresh this tab",
      } satisfies BridgeResponse,
      window.location.origin,
    );
  }
});
