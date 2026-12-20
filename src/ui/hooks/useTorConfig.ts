import { useCallback, useEffect, useState } from "react";

export interface TorUiConfig {
  enabled: boolean;
  tor2webFallback: boolean;
  gateway: "onion.ws" | "onion.pet" | "onion.ly";
  socksProxyHint: string;
}

const STORAGE_KEY = "swig_lping_tor_v1";

export const DEFAULT_TOR_CONFIG: TorUiConfig = {
  enabled: false,
  tor2webFallback: false,
  gateway: "onion.ws",
  socksProxyHint: "socks5h://127.0.0.1:9050",
};

function loadTorConfig(): TorUiConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_TOR_CONFIG;
    const p = JSON.parse(raw) as Partial<TorUiConfig>;
    return {
      enabled: Boolean(p.enabled),
      tor2webFallback: Boolean(p.tor2webFallback),
      gateway:
        p.gateway === "onion.pet" || p.gateway === "onion.ly" || p.gateway === "onion.ws"
          ? p.gateway
          : "onion.ws",
      socksProxyHint:
        typeof p.socksProxyHint === "string" && p.socksProxyHint.startsWith("socks")
          ? p.socksProxyHint
          : DEFAULT_TOR_CONFIG.socksProxyHint,
    };
  } catch {
    return DEFAULT_TOR_CONFIG;
  }
}

export function useTorConfig() {
  const [tor, setTor] = useState<TorUiConfig>(loadTorConfig);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(tor));
    } catch {
      // ignore quota errors
    }
  }, [tor]);

  const setEnabled = useCallback((enabled: boolean) => {
    setTor((prev) => ({ ...prev, enabled }));
  }, []);

  const setTor2webFallback = useCallback((tor2webFallback: boolean) => {
    setTor((prev) => ({ ...prev, tor2webFallback }));
  }, []);

  const setGateway = useCallback((gateway: TorUiConfig["gateway"]) => {
    setTor((prev) => ({ ...prev, gateway }));
  }, []);

  return { tor, setEnabled, setTor2webFallback, setGateway };
}
