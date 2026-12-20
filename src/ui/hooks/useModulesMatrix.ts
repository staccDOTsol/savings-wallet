import { useCallback, useEffect, useState } from "react";
import type { EnginesConfig, MatrixConfig, ModulesConfig } from "../types.ts";

const STORAGE_KEY = "swig_lping_matrix_v1";

export const DEFAULT_MATRIX: MatrixConfig = {
  engines: {
    swig: true,
    squads: true,
  },
  modules: {
    txSim: true,
    autoSave: true,
    rulePresets: true,
    swapLock: true,
    gobbler: false,
  },
};

function loadMatrix(): MatrixConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_MATRIX;
    const parsed = JSON.parse(raw) as Partial<MatrixConfig>;
    return {
      engines: {
        swig: parsed.engines?.swig ?? DEFAULT_MATRIX.engines.swig,
        squads: parsed.engines?.squads ?? DEFAULT_MATRIX.engines.squads,
      },
      modules: {
        txSim: parsed.modules?.txSim ?? DEFAULT_MATRIX.modules.txSim,
        autoSave: parsed.modules?.autoSave ?? DEFAULT_MATRIX.modules.autoSave,
        rulePresets: parsed.modules?.rulePresets ?? DEFAULT_MATRIX.modules.rulePresets,
        swapLock: parsed.modules?.swapLock ?? DEFAULT_MATRIX.modules.swapLock,
        gobbler: parsed.modules?.gobbler ?? DEFAULT_MATRIX.modules.gobbler,
      },
    };
  } catch {
    return DEFAULT_MATRIX;
  }
}

export function useModulesMatrix() {
  const [matrix, setMatrix] = useState<MatrixConfig>(loadMatrix);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(matrix));
    } catch {
      // ignore storage quota errors
    }
  }, [matrix]);

  const toggleEngine = useCallback((key: keyof EnginesConfig) => {
    setMatrix((prev) => {
      const nextVal = !prev.engines[key];
      // Prevent disabling both policy engines simultaneously
      if (!nextVal && key === "swig" && !prev.engines.squads) return prev;
      if (!nextVal && key === "squads" && !prev.engines.swig) return prev;
      return {
        ...prev,
        engines: { ...prev.engines, [key]: nextVal },
      };
    });
  }, []);

  const toggleModule = useCallback((key: keyof ModulesConfig) => {
    setMatrix((prev) => ({
      ...prev,
      modules: { ...prev.modules, [key]: !prev.modules[key] },
    }));
  }, []);

  const resetMatrix = useCallback(() => {
    setMatrix(DEFAULT_MATRIX);
  }, []);

  const activeCount =
    Number(matrix.engines.swig) +
    Number(matrix.engines.squads) +
    Number(matrix.modules.txSim) +
    Number(matrix.modules.autoSave) +
    Number(matrix.modules.rulePresets) +
    Number(matrix.modules.swapLock) +
    Number(matrix.modules.gobbler);

  return { matrix, toggleEngine, toggleModule, resetMatrix, activeCount };
}
