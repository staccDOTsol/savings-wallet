// Composable N×N Engine × Module Matrix config persisted locally (smart defaults ON).

import { DEFAULT_RPC_URL } from "./codec.ts";
import { createDefaultStorage, type VaultStorage } from "./vault.ts";

import type { SimulationResult } from "./tx-engine.ts";

export const CONFIG_STORAGE_KEY = "swig_lping_config_v1";
export const DEFAULT_AUTO_APPROVE_MAX_LAMPORTS = "100000000"; // 0.1 SOL per tx

export interface AutoApproveRule {
  enabled: boolean;
  maxLamportsPerTx: string;
  enabledAt: number;
}

export interface WalletEnginesConfig {
  swig: boolean;
  squads: boolean;
}

export interface WalletModulesConfig {
  txSim: boolean;
  rulePresets: boolean;
  swapLock: boolean;
  autoSave: boolean;
  gobbler: boolean;
}

export interface WalletConfig {
  engines: WalletEnginesConfig;
  modules: WalletModulesConfig;
  rpcUrl: string;
  autoLockMinutes: number;
  autoApproveGlobal: boolean;
  autoApproveOrigins: Record<string, AutoApproveRule>;
}

export const DEFAULT_WALLET_CONFIG: WalletConfig = {
  engines: {
    swig: true,
    squads: true,
  },
  modules: {
    txSim: true,
    rulePresets: true,
    swapLock: true,
    autoSave: true,
    gobbler: false,
  },
  rpcUrl: DEFAULT_RPC_URL,
  autoLockMinutes: 15,
  autoApproveGlobal: false,
  autoApproveOrigins: {},
};

export async function loadWalletConfig(storage: VaultStorage = createDefaultStorage()): Promise<WalletConfig> {
  try {
    const raw = await storage.getItem(CONFIG_STORAGE_KEY);
    if (!raw) return structuredClone(DEFAULT_WALLET_CONFIG);
    const parsed = JSON.parse(raw) as Partial<WalletConfig>;
    return {
      engines: {
        swig: parsed.engines?.swig ?? DEFAULT_WALLET_CONFIG.engines.swig,
        squads: parsed.engines?.squads ?? DEFAULT_WALLET_CONFIG.engines.squads,
      },
      modules: {
        txSim: parsed.modules?.txSim ?? DEFAULT_WALLET_CONFIG.modules.txSim,
        rulePresets: parsed.modules?.rulePresets ?? DEFAULT_WALLET_CONFIG.modules.rulePresets,
        swapLock: parsed.modules?.swapLock ?? DEFAULT_WALLET_CONFIG.modules.swapLock,
        autoSave: parsed.modules?.autoSave ?? DEFAULT_WALLET_CONFIG.modules.autoSave,
        gobbler: parsed.modules?.gobbler ?? DEFAULT_WALLET_CONFIG.modules.gobbler,
      },
      rpcUrl: typeof parsed.rpcUrl === "string" && parsed.rpcUrl.startsWith("http")
        ? parsed.rpcUrl
        : DEFAULT_WALLET_CONFIG.rpcUrl,
      autoLockMinutes:
        typeof parsed.autoLockMinutes === "number" && parsed.autoLockMinutes >= 1 && parsed.autoLockMinutes <= 120
          ? Math.floor(parsed.autoLockMinutes)
          : DEFAULT_WALLET_CONFIG.autoLockMinutes,
      autoApproveGlobal: Boolean(parsed.autoApproveGlobal),
      autoApproveOrigins:
        parsed.autoApproveOrigins && typeof parsed.autoApproveOrigins === "object"
          ? parsed.autoApproveOrigins
          : {},
    };
  } catch {
    return structuredClone(DEFAULT_WALLET_CONFIG);
  }
}

export async function saveWalletConfig(
  cfg: WalletConfig,
  storage: VaultStorage = createDefaultStorage(),
): Promise<WalletConfig> {
  await storage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(cfg));
  return cfg;
}

/**
 * Sim-gated safety check for Backpack-style auto-approve.
 * NEVER skips simulateTx — any failed sim, warning, unknown payer delta,
 * or outflow above cap MUST force an interactive popup approval.
 */
export function evaluateAutoApprove(
  cfg: WalletConfig,
  origin: string,
  sim: SimulationResult,
): { allow: boolean; reason: string } {
  const rule = cfg.autoApproveOrigins[origin];
  const enabled = Boolean(rule?.enabled || cfg.autoApproveGlobal);
  if (!enabled) {
    return { allow: false, reason: "Auto-approve disabled" };
  }
  if (!sim.attempted || !sim.ok) {
    return { allow: false, reason: "Simulation failed — forcing popup" };
  }
  if (sim.hasUnexpectedOutflow || sim.riskWarnings.length > 0) {
    return { allow: false, reason: "Simulation warning — forcing popup" };
  }
  if (sim.payerDeltaLamports === null) {
    return { allow: false, reason: "Unknown payer SOL delta — forcing popup" };
  }
  let maxLam = BigInt(DEFAULT_AUTO_APPROVE_MAX_LAMPORTS);
  try {
    const parsedMax = BigInt(rule?.maxLamportsPerTx ?? DEFAULT_AUTO_APPROVE_MAX_LAMPORTS);
    if (parsedMax >= 0n) maxLam = parsedMax;
  } catch {
    maxLam = BigInt(DEFAULT_AUTO_APPROVE_MAX_LAMPORTS);
  }
  const absDelta = sim.payerDeltaLamports < 0n ? -sim.payerDeltaLamports : sim.payerDeltaLamports;
  if (absDelta > maxLam) {
    return { allow: false, reason: "Outflow exceeds per-tx auto-approve cap — forcing popup" };
  }
  return { allow: true, reason: "Sim OK, 0 warnings, within cap" };
}
