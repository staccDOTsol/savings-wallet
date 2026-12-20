/**
 * Swig LPING Wallet — Zero-dependency drop-in PWA + Wallet Standard (0x81) Kit
 * Usage:
 *   import { discoverSwigWallet, requestAppSession, isPwaInstalled, getEcosystemUrls } from "https://wallet.lping.fun/swig-pwa-kit.js";
 */

export const WALLET_ORIGIN = "https://wallet.lping.fun";
export const SWIG_PROGRAM_ID = "swigypWHEksbC64pWKwah1WTeh9JXwx8H1rJHLdbQMB";
export const LP_ZAP_PROGRAM_ID = "ETZVHjJsKTN6xdByfuEmaNmxmYDzpp8LmiTzpNqX4AnQ";
export const ORCA_WHIRLPOOL_PROGRAM_ID = "whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc";

export const ECOSYSTEM_URLS = Object.freeze({
  wallet: "https://wallet.lping.fun",
  jup: "https://jup.lping.fun",
  vault: "https://vault.lping.fun",
  arena: "https://arena.lping.fun",
  lping: "https://lping.fun",
  torosol: "https://torosol.fun",
  holosol: "https://holosol.xyz",
});

export function getEcosystemUrls() {
  return ECOSYSTEM_URLS;
}

export function isPwaInstalled() {
  if (typeof window === "undefined") return false;
  const standalone =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(display-mode: standalone)").matches;
  const iosStandalone = Boolean(window.navigator && window.navigator.standalone);
  return Boolean(standalone || iosStandalone);
}

/**
 * Fetch the canonical public app-scope catalog (zero secrets) from wallet.lping.fun.
 */
export async function fetchAppScopes(origin = WALLET_ORIGIN) {
  const res = await fetch(`${origin.replace(/\/$/, "")}/api/app-scopes`, {
    headers: { accept: "application/json" },
  });
  if (!res.ok) throw new Error(`Failed to fetch app scopes: HTTP ${res.status}`);
  return res.json();
}

/**
 * Discover the "Swig LPING" Wallet Standard provider (supports native TransactionV1 0x81)
 * or window.swigLping fallback injected by the Chrome/Brave/Firefox MV3 extension.
 */
export function discoverSwigWallet(timeoutMs = 1200) {
  if (typeof window === "undefined") return Promise.resolve(null);
  if (window.swigLping) {
    return Promise.resolve({ type: "injected", wallet: window.swigLping });
  }

  return new Promise((resolve) => {
    let settled = false;
    const done = (result) => {
      if (settled) return;
      settled = true;
      window.removeEventListener("wallet-standard:register-wallet", onRegister);
      clearTimeout(timer);
      resolve(result);
    };

    const onRegister = (event) => {
      const register = (w) => {
        if (w && typeof w.name === "string" && /swig/i.test(w.name)) {
          done({
            type: "wallet-standard",
            wallet: w,
            supportsV1: Boolean(w.features && w.features["solana:signTransactionV1"]),
          });
        }
      };
      if (event && typeof event.detail === "function") {
        try {
          event.detail({ register });
        } catch {
          // ignore third-party registration errors
        }
      }
    };

    window.addEventListener("wallet-standard:register-wallet", onRegister);
    try {
      window.dispatchEvent(
        new CustomEvent("wallet-standard:app-ready", {
          detail: {
            register: (w) => {
              if (w && typeof w.name === "string" && /swig/i.test(w.name)) {
                done({
                  type: "wallet-standard",
                  wallet: w,
                  supportsV1: Boolean(w.features && w.features["solana:signTransactionV1"]),
                });
              }
            },
          },
        }),
      );
    } catch {
      // ignore
    }

    const timer = setTimeout(() => {
      if (window.swigLping) {
        done({ type: "injected", wallet: window.swigLping, supportsV1: true });
      } else {
        done(null);
      }
    }, timeoutMs);
  });
}

/**
 * Request a least-privilege Swig session key scoped to `appId` (opens wallet approval queue).
 * Falls back to opening wallet.lping.fun/?app=<appId> if the extension isn't installed.
 */
export async function requestAppSession(appId, opts = {}) {
  const provider = window.swigLping;
  if (provider && typeof provider.requestAppSession === "function") {
    return provider.requestAppSession(appId, opts);
  }
  const url = `${WALLET_ORIGIN}/?grantApp=${encodeURIComponent(appId)}`;
  return {
    ok: false,
    reason: "extension_not_installed",
    installUrl: WALLET_ORIGIN,
    grantUrl: url,
  };
}
