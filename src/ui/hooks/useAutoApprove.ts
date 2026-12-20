import { useCallback, useEffect, useState } from "react";

export interface AutoApproveEntry {
  enabled: boolean;
  maxLamportsPerTx: string;
  enabledAt: number;
}

export interface AutoApproveState {
  globalEnabled: boolean;
  maxLamportsPerTx: string;
  origins: Record<string, AutoApproveEntry>;
}

const STORAGE_KEY = "swig_lping_auto_approve_v1";
const DEFAULT_MAX_LAMPORTS = "100000000"; // 0.1 SOL / tx

const DEFAULT_STATE: AutoApproveState = {
  globalEnabled: false,
  maxLamportsPerTx: DEFAULT_MAX_LAMPORTS,
  origins: {},
};

function loadState(): AutoApproveState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_STATE;
    const p = JSON.parse(raw) as Partial<AutoApproveState>;
    return {
      globalEnabled: Boolean(p.globalEnabled),
      maxLamportsPerTx: typeof p.maxLamportsPerTx === "string" ? p.maxLamportsPerTx : DEFAULT_MAX_LAMPORTS,
      origins: p.origins && typeof p.origins === "object" ? p.origins : {},
    };
  } catch {
    return DEFAULT_STATE;
  }
}

function normalizeOrigin(raw: string): string {
  try {
    const first = raw.split("·")[0].trim();
    const u = new URL(first);
    return u.origin;
  } catch {
    return raw.split("·")[0].trim();
  }
}

function notifyExt(msg: Record<string, unknown>) {
  const g = globalThis as unknown as {
    browser?: { runtime?: typeof chrome.runtime };
    chrome?: { runtime?: typeof chrome.runtime };
  };
  const rt = g.browser?.runtime ?? g.chrome?.runtime;
  if (rt?.sendMessage) {
    try {
      rt.sendMessage(msg, () => {
        // ignore response in fire-and-forget sync
      });
    } catch {
      // ignore outside extension context
    }
  }
}

export function useAutoApprove() {
  const [state, setState] = useState<AutoApproveState>(loadState);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // ignore quota errors
    }
  }, [state]);

  const setOriginAutoApprove = useCallback((rawOrigin: string, enabled: boolean, maxLamportsPerTx = DEFAULT_MAX_LAMPORTS) => {
    const origin = normalizeOrigin(rawOrigin);
    if (!origin) return;
    setState((prev) => {
      const nextOrigins = { ...prev.origins };
      if (enabled) {
        nextOrigins[origin] = { enabled: true, maxLamportsPerTx, enabledAt: Date.now() };
      } else {
        delete nextOrigins[origin];
      }
      return { ...prev, origins: nextOrigins };
    });
    notifyExt({ type: "swig:setAutoApprove", origin, enabled, maxLamportsPerTx });
  }, []);

  const setGlobalAutoApprove = useCallback((enabled: boolean, maxLamportsPerTx = DEFAULT_MAX_LAMPORTS) => {
    setState((prev) => ({ ...prev, globalEnabled: enabled, maxLamportsPerTx }));
    notifyExt({ type: "swig:setAutoApprove", global: true, enabled, maxLamportsPerTx });
  }, []);

  const revokeAll = useCallback(() => {
    setState({ ...DEFAULT_STATE, origins: {} });
    notifyExt({ type: "swig:clearAutoApprove" });
  }, []);

  const isOriginAllowed = useCallback(
    (rawOrigin: string) => {
      const origin = normalizeOrigin(rawOrigin);
      return Boolean(state.origins[origin]?.enabled);
    },
    [state.origins],
  );

  return {
    state,
    isOriginAllowed,
    setOriginAutoApprove,
    setGlobalAutoApprove,
    revokeAll,
  };
}
