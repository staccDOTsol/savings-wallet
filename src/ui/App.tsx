import type { RequotePreview } from "../core/jupiter-requote.ts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Connection, Keypair, PublicKey, SystemProgram, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import {
  APP_SCOPES,
  validateAppSessionRequest,
} from "../core/app-scopes.ts";
import { buildAutoSavePlan, type AutoSavePlan } from "../core/auto-save.ts";
import {
  DEFAULT_RPC_URL,
  HOLOSOL_TREASURY,
  WSOL_MINT,
  SWIG_PROGRAM_ID,
  shortAddr,
} from "./constants.ts";
import { EncryptedVault, createDefaultStorage, type PublicAccountSummary } from "../core/vault.ts";
import {
  EST_CREATE_SWIG_RENT_LAMPORTS,
  buildActionsFromPreset,
  buildAddRoleTx,
  buildAuthorityInfo,
  buildDirectSolTransferTx,
  buildRemoveRoleTx,
  createSwig,
  deriveSwigIdFromOwner,
  deriveSwigPdaFromId,
  fetchSwigState,
  type DecodedSwigRole as CoreSwigRole,
  type SwigPresetId,
} from "../core/swig.ts";
import { resolveDomainToOnion } from "../core/ouija.ts";
import { isValidPubkey } from "../core/codec.ts";
import { inspectSquadsAccount } from "../core/squads.ts";
import {
  decodeTxSummary,
  sendAndConfirmWire,
  signWireTransaction,
  simulateTx,
  type SimulationResult,
} from "../core/tx-engine.ts";
import { decodeBase64, encodeBase64 } from "../core/codec.ts";
import { buildAllDomainsRegisterTx, type AllDomainsQuote } from "../core/alldomains.ts";
import { detectMintInitFromWire } from "../core/mint-detect.ts";
import { buildSubmitReviewTx, type OnchainXnftRecord } from "../core/xnft-reviews.ts";
import { currentConnection, type PendingApproval, type PopupBackgroundState, type PopupMessage } from "../core/protocol.ts";
import { mapTokenDelta } from "./token-delta.ts";
import { useModulesMatrix } from "./hooks/useModulesMatrix.ts";
import { useAutoApprove } from "./hooks/useAutoApprove.ts";
import { useTorConfig } from "./hooks/useTorConfig.ts";
import { fetchWalletPortfolio } from "./rpc/portfolio.ts";
import { TopBar } from "./components/TopBar.tsx";
import { OnboardingView } from "./components/OnboardingView.tsx";
import { AccountSwitcher } from "./components/AccountSwitcher.tsx";
import { WalletHomeView } from "./components/WalletHomeView.tsx";
import { RulesView } from "./components/RulesView.tsx";
import { SendView, type PinnedContact } from "./components/SendView.tsx";
import { ApprovalView } from "./components/ApprovalView.tsx";
import { ModulesDrawer } from "./components/ModulesDrawer.tsx";
import { loadCaLinksEnabled, setCaLinksConsent, watchCaLinksConsent } from "../extension/ca-linkifier.ts";
import { ExtensionCard } from "./components/ExtensionCard.tsx";
import { ConnectedAppsCard, type AppScopeItem } from "./components/ConnectedAppsCard.tsx";
import { LiveCountersStrip } from "./components/LiveCountersStrip.tsx";
import { XnftLauncherView, type XnftBridgeHandlerParams } from "./components/XnftLauncherView.tsx";
import { OuijaPanel } from "./components/OuijaPanel.tsx";
import type {
  ActiveAccountMode,
  AppTab,
  ApprovalRequest,
  AutoSaveLegPreview,
  AutoSavePreview,
  DecodedSwigRole,
  RulePresetId,
  SimDelta,
  SimulationPreview,
  SquadsAccountState,
  SwigAccountState,
  WalletMode,
  WalletPortfolio,
  XnftEntry,
} from "./types.ts";

const EMPTY_PORTFOLIO: WalletPortfolio = {
  address: "",
  solBalance: 0,
  solPriceUsd: null,
  solUsd: null,
  totalUsd: null,
  tokens: [],
  nfts: [],
  loading: false,
  error: null,
  asOf: null,
};

const EMPTY_SWIG: SwigAccountState = {
  deployed: false,
  pda: "",
  swigIdHex: "",
  walletAddress: "",
  rentEstimateLamports: Number(EST_CREATE_SWIG_RENT_LAMPORTS),
  roles: [],
  loading: false,
  error: null,
};

const EMPTY_SQUADS: SquadsAccountState = {
  deployed: false,
  pda: "",
  owner: null,
  lamports: 0,
  dataLen: 0,
  verifiedProgram: false,
  loading: false,
  error: null,
};

const DEFAULT_APP_SCOPES: AppScopeItem[] = APP_SCOPES.map((s) => ({
  appId: s.id,
  label: s.origin.replace(/^https?:\/\//, ""),
  origin: s.origin,
  dailySolCapLamports: Number(s.solRecurringCapLamports),
  sessionHours: s.sessionDurationLabel === "7d" ? 168 : 24,
  programs: s.destinationAllowlist ? [...s.programIds, ...s.destinationAllowlist] : [...s.programIds],
  note: s.note,
  unavailablePrograms: s.unavailablePrograms,
  available: !(s.unavailablePrograms?.length && !s.programIds.length),
}));

function isSafeRpcUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

function getExtRuntime(): typeof chrome.runtime | null {
  const g = globalThis as unknown as {
    browser?: { runtime?: typeof chrome.runtime };
    chrome?: { runtime?: typeof chrome.runtime };
  };
  return g.browser?.runtime ?? g.chrome?.runtime ?? null;
}

async function sendPopupMsg<T = unknown>(msg: PopupMessage): Promise<T | null> {
  const runtime = getExtRuntime();
  if (!runtime?.sendMessage) return null;
  try {
    return (await runtime.sendMessage(msg)) ?? null;
  } catch {
    return null;
  }
}

function mapCoreRole(r: CoreSwigRole, activePubkey: string): DecodedSwigRole {
  const authType: DecodedSwigRole["authorityType"] = r.authorityType.includes("Passkey")
    ? "secp256r1"
    : r.authorityType.includes("Ed25519")
      ? "Ed25519"
      : "Unknown";
  const firstSol = r.solLimits[0];
  const actionsSummary: string[] = [];
  if (r.isRoot) actionsSummary.push("All");
  else if (r.canManageAuthority) actionsSummary.push("Manage Authority");
  if (r.isSessionBased) actionsSummary.push("Session");
  if (r.programAll) actionsSummary.push("All Programs");

  return {
    roleId: r.id,
    authorityType: authType,
    authorityPubkey: r.authorityAddress || r.signerAddress,
    isCurrentSigner: r.signerAddress === activePubkey,
    isRoot: r.isRoot,
    solLimitRemainingLamports: firstSol?.remainingLamports ?? null,
    solLimitMaxLamports: firstSol?.recurringAmountLamports ?? firstSol?.remainingLamports ?? null,
    solLimitWindowSlots: firstSol?.windowSlots ? Number(firstSol.windowSlots) : null,
    allowedPrograms: r.allowedPrograms.map((p) => p.programId),
    expirySlot: r.expirationSlot ? Number(r.expirationSlot) : null,
    actionsSummary,
  };
}

function mapSimResult(sim: SimulationResult, ownerAddr?: string): SimulationPreview {
  const deltas: SimDelta[] = [];
  let hiddenRentCount = 0;
  for (const ld of sim.lamportDeltas) {
    const isPrimary =
      ld.label === "Fee Payer" ||
      ld.label === "Swig Smart Account" ||
      ld.label === "Holosol Treasury";
    if (!isPrimary) {
      hiddenRentCount++;
      continue;
    }
    if (ld.deltaLamports === 0n && ld.label !== "Fee Payer") continue;
    deltas.push({
      label: ld.label,
      symbol: "SOL",
      deltaUi: Number(ld.deltaLamports) / 1e9,
      isRisk: sim.hasUnexpectedOutflow && ld.deltaLamports < 0n,
    });
  }
  for (const td of sim.tokenDeltas) {
    if (td.mint === "11111111111111111111111111111111") continue;
    if (ownerAddr && td.owner !== ownerAddr) continue;
    deltas.push(mapTokenDelta(td));
  }
  if (hiddenRentCount > 0 && deltas.length === 0) {
    deltas.push({ label: `${hiddenRentCount} account updates`, symbol: "SOL", deltaUi: 0 });
  }

  return {
    attempted: sim.attempted,
    ok: sim.ok,
    err: sim.riskWarnings.length > 0 ? sim.riskWarnings.join(" · ") : sim.err,
    unitsConsumed: sim.unitsConsumed,
    feeLamports: 5_000,
    rentLamports: 0,
    deltas,
    programs: sim.programIds,
    logs: sim.logs,
  };
}

function mapAutoSavePlan(plan: AutoSavePlan): AutoSavePreview {
  const mapLeg = (leg: AutoSavePlan["inLeg"]): AutoSaveLegPreview | null => {
    if (!leg) return null;
    const scale = 10 ** leg.decimals;
    return {
      direction: leg.side,
      symbol: leg.symbol,
      mint: leg.mint,
      decimals: leg.decimals,
      deltaAbsUi: Number(leg.absAtomic) / scale,
      bps: leg.bps,
      lockUi: Number(leg.totalLockAtomic) / scale,
      userSaveUi: Number(leg.userSaveAtomic) / scale,
      rake331nUi: Number(leg.rake331nAtomic) / scale,
    };
  };
  return {
    enabled: plan.enabled,
    mode:
      plan.mode === "disabled" || plan.mode === "none"
        ? "no-delta"
        : plan.mode,
    legsMask: plan.legsMask,
    inBps: plan.inLeg?.bps ?? 45,
    outBps: plan.outLeg?.bps ?? 45,
    inLeg: mapLeg(plan.inLeg),
    outLeg: mapLeg(plan.outLeg),
    lockWireBase64: plan.lockWireBase64,
    note: plan.note,
  };
}

function presetToCore(preset: RulePresetId): SwigPresetId {
  switch (preset) {
    case "daily_sol":
      return "daily_sol_cap";
    case "swap_lock_only":
      return "swap_lock_only";
    case "session_24h":
      return "session_24h";
    case "recovery":
      return "recovery";
  }
}

interface AppProps {
  mode: WalletMode;
}

export function App({ mode }: AppProps) {
  const vaultRef = useRef<EncryptedVault | null>(null);
  if (!vaultRef.current) {
    vaultRef.current = new EncryptedVault({ storage: createDefaultStorage() });
  }

  const { matrix, toggleEngine, toggleModule, resetMatrix, activeCount } = useModulesMatrix();
  const autoApproveHook = useAutoApprove();
  const torHook = useTorConfig();
  const [xnftOuijaOpen, setXnftOuijaOpen] = useState(false);

  const [rpcUrl, setRpcUrl] = useState(DEFAULT_RPC_URL);
  const [booted, setBooted] = useState(false);
  const [vaultExists, setVaultExists] = useState(false);
  const [unlocked, setUnlocked] = useState(false);
  const [watchOnly, setWatchOnly] = useState(false);
  const [eoaAddress, setEoaAddress] = useState("");
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [tab, setTab] = useState<AppTab>("home");
  const [activeMode, setActiveMode] = useState<ActiveAccountMode>("eoa");
  const [modulesOpen, setModulesOpen] = useState(false);
  const [accountsOpen, setAccountsOpen] = useState(false);
  const [vaultAccounts, setVaultAccounts] = useState<PublicAccountSummary[]>([]);
  const [activeAccountId, setActiveAccountId] = useState("");

  const [portfolio, setPortfolio] = useState<WalletPortfolio>(EMPTY_PORTFOLIO);
  const [swigState, setSwigState] = useState<SwigAccountState>(EMPTY_SWIG);
  const [squadsState, setSquadsState] = useState<SquadsAccountState>(EMPTY_SQUADS);

  const [approval, setApproval] = useState<ApprovalRequest | null>(null);
  const [extApprovalId, setExtApprovalId] = useState<string | null>(null);
  const [extLocked, setExtLocked] = useState(false);
  const [extSignerMode, setExtSignerMode] = useState<"swig" | "eoa">("eoa");
  const [extSwigWallet, setExtSwigWallet] = useState<string | null>(null);
  const [extFeePayer, setExtFeePayer] = useState<string | null>(null);
  const [extFeePayerOptions, setExtFeePayerOptions] = useState<Array<{pubkey: string; label: string}>>([]);
  const [caLinksEnabled, setCaLinksEnabled] = useState(false);
  const [caLinksBusy, setCaLinksBusy] = useState(false);
  const [caLinksError, setCaLinksError] = useState("");
  useEffect(() => {
    if (mode !== "popup" || !modulesOpen) return;
    let revision = 0;
    function syncConsent() {
      const current = ++revision;
      void loadCaLinksEnabled().then((enabled) => {
        if (current === revision) setCaLinksEnabled(enabled);
      }).catch(() => {
        if (current === revision) setCaLinksError("Couldn’t verify page access. Reopen Modules to retry.");
      });
    }
    const unsubscribe = watchCaLinksConsent(syncConsent);
    syncConsent();
    return () => {
      revision++;
      unsubscribe();
    };
  }, [mode, modulesOpen]);

  async function toggleCaLinks(enabled: boolean) {
    if (caLinksBusy) return;
    setCaLinksBusy(true);
    setCaLinksError("");
    try {
      await setCaLinksConsent(enabled);
      setCaLinksEnabled(enabled);
    } catch {
      try {
        const current = await loadCaLinksEnabled();
        setCaLinksEnabled(current);
        setCaLinksError(current
          ? "Page lookups are still on. Try again."
          : enabled ? "Page access wasn’t granted. Lookups are off."
          : "Lookups are off. Check website access in Firefox settings.");
      } catch {
        setCaLinksError("Couldn’t verify page access. Reopen Modules to retry.");
      }
    } finally {
      setCaLinksBusy(false);
    }
  }
  const [confirmedTx, setConfirmedTx] = useState<{
    signature: string;
    slot?: number;
    solscanUrl: string;
    replacement?: boolean;
    autoSaved?: boolean;
    autoSaveLamports?: string;
    autoSaveReusedPos?: boolean;
    autoSaveFallback?: string;
  } | null>(null);
  const [approvalBusy, setApprovalBusy] = useState(false);
  const [approvalError, setApprovalError] = useState<string | null>(null);
  const [replacement, setReplacement] = useState<RequotePreview|null>(null);
  useEffect(()=>setReplacement(null),[approval?.id]);
  const [statusBanner, setStatusBanner] = useState<{ kind: "accent" | "danger"; text: string } | null>(null);

  const [sendBusy, setSendBusy] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [swapLockBusy, setSwapLockBusy] = useState(false);
  const [swapLockStatus, setSwapLockStatus] = useState<string | null>(null);
  const [busyPreset, setBusyPreset] = useState<RulePresetId | "create" | number | null>(null);
  const [rulesError, setRulesError] = useState<string | null>(null);
  const [appScopes, setAppScopes] = useState<AppScopeItem[]>(DEFAULT_APP_SCOPES);
  const [xnfts, setXnfts] = useState<XnftEntry[]>([]);
  const [xnftsLoading, setXnftsLoading] = useState(true);
  const [activeXnft, setActiveXnft] = useState<XnftEntry | null>(null);
  const pendingXnftAccountRef = useRef<string | null>(null);
  const pendingXnftReplyRef = useRef<((ok: boolean, result?: unknown, error?: string) => void) | null>(null);
  const swigAutoDeployAttemptedRef = useRef<Set<string>>(new Set());
  const autoModePickedRef = useRef<string | null>(null);

  const urlParams = useMemo(() => new URLSearchParams(window.location.search), []);
  const pendingApprovalParam = urlParams.get("approval");
  const effectiveRpc = isSafeRpcUrl(rpcUrl) ? rpcUrl : DEFAULT_RPC_URL;

  const hydratePendingApproval = useCallback(
    async (pending: PendingApproval) => {
      const txB64 = pending.txsBase64?.[0];
      if (pending.kind === "signMessage") {
        let msgText = "(binary payload)";
        if (pending.messageBase64) {
          try {
            msgText = new TextDecoder().decode(decodeBase64(pending.messageBase64));
          } catch {
            msgText = pending.messageBase64;
          }
        }
        setApproval({
          id: pending.id,
          expectedAccount: pending.expectedAccount,
          origin: pending.origin,
          kind: "signMessage",
          version: "legacy",
          wireBytes: pending.messageBase64 ? decodeBase64(pending.messageBase64).length : 0,
          maxWireBytes: 4096,
          signerCount: 1,
          existingSigCount: 0,
          messageText: msgText,
          simulation: null,
          createdAt: pending.createdAt,
        });
        setExtApprovalId(pending.id);
        return;
      }

      if (pending.kind === "connect" || pending.kind === "requestAppSession") {
        let msgText = "Share your selected address. This request cannot sign or send a transaction.";
        let errText: string | null = null;
        if (pending.kind === "requestAppSession") {
          const check = validateAppSessionRequest(pending.appId ?? "", pending.origin);
          if (!check.ok) {
            errText = check.error;
            msgText = `Blocked session request for "${pending.appId ?? ""}"`;
          } else {
            msgText = `Grant ${check.scope.sessionDurationLabel} session (${check.scope.solRecurringCapUi}) to ${check.scope.name}${check.originWarning ? ` — WARNING: ${check.originWarning}` : ""}`;
          }
        }
        setApproval({
          id: pending.id,
          expectedAccount: pending.expectedAccount,
          origin: pending.origin,
          kind: "signMessage",
          version: "legacy",
          wireBytes: 0,
          maxWireBytes: 4096,
          signerCount: 1,
          existingSigCount: 0,
          messageText: msgText,
          connection: pending.kind === "connect",
          simulation: null,
          createdAt: pending.createdAt,
        });
        setApprovalError(errText);
        setExtApprovalId(pending.id);
        return;
      }

      if (!txB64) return;
      try {
        const wire = decodeBase64(txB64);
        const summary = decodeTxSummary(wire);
        const mintInit = detectMintInitFromWire(wire);
        const sim = matrix.modules.txSim
          ? await simulateTx(wire, {
              rpcUrl: effectiveRpc,
              swigAddress: swigState.deployed ? swigState.pda : undefined,
            })
          : null;

        const autoSave = sim
          ? mapAutoSavePlan(
              buildAutoSavePlan({
                summary,
                sim,
                user: eoaAddress || summary.feePayer,
                enabled: matrix.modules.autoSave,
              }),
            )
          : null;

        setApproval({
          id: pending.id,
          expectedAccount: pending.expectedAccount,
          returnForCosign: pending.returnForCosign,
          origin: pending.origin,
          kind:
            pending.kind === "signAndSendTransaction" || pending.kind === "signAndSendTransactionV1"
              ? "signAndSendTransaction"
              : pending.kind === "signAllTransactions"
                ? "signAllTransactions"
                : "signTransaction",
          version: summary.version === 1 ? "v1" : summary.version === 0 ? "v0" : "legacy",
          wireBase64: txB64,
          wireBytes: summary.byteLength,
          maxWireBytes: summary.maxByteLength,
          signerCount: summary.numRequiredSignatures,
          originalFeePayer: summary.feePayer,
          existingSigCount: summary.preSignedIndexes.length,
          activeRoleLabel: activeMode === "swig" && swigState.deployed ? "Swig PDA role" : "Direct EOA signer",
          simulation: sim ? mapSimResult(sim, eoaAddress || summary.feePayer) : null,
          autoSave,
          mintInit,
          createdAt: pending.createdAt,
        });
        setExtApprovalId(pending.id);
      } catch (err) {
        setApprovalError(err instanceof Error ? err.message : "Failed to parse incoming transaction");
      }
    },
    [activeMode, appScopes, effectiveRpc, matrix.modules.txSim, swigState.deployed, swigState.pda],
  );

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const exists = await vaultRef.current!.exists();
        if (!alive) return;
        setVaultExists(exists);
      } finally {
        if (alive && !pendingApprovalParam) setBooted(true);
      }
    })();

    if (mode === "pwa") {
      fetch("/api/app-scopes", { headers: { accept: "application/json" } })
        .then((r) => (r.ok ? r.json() : null))
        .then((data: { scopes?: AppScopeItem[] } | null) => {
          if (alive && data?.scopes && Array.isArray(data.scopes) && data.scopes.length > 0) {
            setAppScopes(data.scopes);
          }
        })
        .catch(() => {
          // keep defaults
        });
    }

    // Load open xNFT registry (works in both PWA and MV3 extension popup!)
    const registryUrls = mode === "popup" ? ["./xnfts/registry.json", "https://wallet.lping.fun/api/xnfts"] : ["/xnfts/registry.json", "/api/xnfts"];
    (async () => {
      for (const u of registryUrls) {
        try {
          const r = await fetch(u, { headers: { accept: "application/json" } });
          if (!r.ok) continue;
          const raw = (await r.json()) as XnftEntry[] | { apps?: XnftEntry[]; xnfts?: XnftEntry[] };
          const list = Array.isArray(raw) ? raw : raw.apps ?? raw.xnfts ?? [];
          if (alive && list.length > 0) {
            setXnfts(list);
            break;
          }
        } catch {
          // try fallback URL
        }
      }
      if (alive) setXnftsLoading(false);
    })();

    if (pendingApprovalParam) {
      void sendPopupMsg<PopupBackgroundState>({ type: "swig:getState" }).then((st) => {
        if (alive && st) {
          setVaultExists(st.hasVault);
          if (typeof st.unlocked === "boolean") setExtLocked(!st.unlocked);
          if (st.signerMode === "swig" || st.signerMode === "eoa") setExtSignerMode(st.signerMode);
          setExtSwigWallet(st.swigWalletAddress ?? null);
          setExtFeePayer(st.activePubkey ?? null);
          setExtFeePayerOptions(st.feePayerOptions ?? []);
        }
      });
      void sendPopupMsg<({ ok?: boolean; approval?: PendingApproval | null } & Partial<PendingApproval>)>({
        type: "swig:getApproval",
        id: pendingApprovalParam,
      })
        .then(async (resp) => {
          const found = resp?.approval ?? (resp?.id && resp?.kind ? (resp as PendingApproval) : null);
          if (alive && found) {
            await hydratePendingApproval(found);
          }
        })
        .finally(() => {
          if (alive) setBooted(true);
        });
    }

    return () => {
      alive = false;
    };
  }, [hydratePendingApproval, mode, pendingApprovalParam]);

  // A pending connect lives in the event page. Firefox may unload it while the
  // user reads the popup. Reconcile only the displayed request until it ends.
  useEffect(() => {
    if (!approval?.connection || !extApprovalId || approval.id !== extApprovalId ||
        pendingApprovalParam !== extApprovalId || approvalBusy) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      const state = await sendPopupMsg<{ approval?: PendingApproval }>({
        type: "swig:getApproval", id: extApprovalId,
      });
      if (stopped) return;
      if (!currentConnection(approval, state?.approval, Date.now())) {
        window.close();
        return;
      }
      timer = setTimeout(check, 15_000);
    };
    timer = setTimeout(check, 15_000);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [approval, approvalBusy, extApprovalId, pendingApprovalParam]);

  const refreshBalances = useCallback(
    async (addr: string) => {
      if (!addr) return;
      setPortfolio((prev) => ({ ...prev, address: addr, loading: true, error: null }));
      try {
        const data = await fetchWalletPortfolio(addr, effectiveRpc);
        setPortfolio(data);
      } catch (err) {
        setPortfolio((prev) => ({
          ...prev,
          loading: false,
          error: err instanceof Error ? err.message : "Failed to sync balances",
        }));
      }
    },
    [effectiveRpc],
  );

  const refreshPolicyState = useCallback(
    async (ownerAddr: string) => {
      if (!ownerAddr) return;
      if (matrix.engines.swig) {
        setSwigState((prev) => ({ ...prev, loading: true, error: null }));
        try {
          const swigId = await deriveSwigIdFromOwner(ownerAddr);
          const pda = deriveSwigPdaFromId(swigId);
          const st = await fetchSwigState(pda, effectiveRpc);
          setSwigState({
            deployed: st.exists,
            pda: st.swigAddress,
            swigIdHex: Array.from(swigId, (b) => b.toString(16).padStart(2, "0")).join(""),
            walletAddress: st.walletAddress ?? ownerAddr,
            rentEstimateLamports: Number(EST_CREATE_SWIG_RENT_LAMPORTS),
            roles: st.roles.map((r) => mapCoreRole(r, ownerAddr)),
            loading: false,
            error: null,
          });
        } catch (err) {
          setSwigState((prev) => ({
            ...prev,
            loading: false,
            error: err instanceof Error ? err.message : "Swig account lookup failed",
          }));
        }
      }

      if (matrix.engines.squads) {
        setSquadsState((prev) => ({ ...prev, loading: true, pda: ownerAddr }));
        try {
          const info = await inspectSquadsAccount(ownerAddr, effectiveRpc);
          setSquadsState({
            deployed: info.isSquadsOwned,
            pda: ownerAddr,
            owner: info.owner,
            lamports: info.lamports,
            dataLen: info.dataLength,
            verifiedProgram: info.isSquadsOwned,
            loading: false,
            error: null,
          });
        } catch (err) {
          setSquadsState((prev) => ({
            ...prev,
            loading: false,
            error: err instanceof Error ? err.message : "Squads check failed",
          }));
        }
      }
    },
    [effectiveRpc, matrix.engines.squads, matrix.engines.swig],
  );

  useEffect(() => {
    if (!unlocked || !eoaAddress) return;
    const balAddr =
      activeMode === "swig" && swigState.deployed && (swigState.walletAddress || swigState.pda)
        ? swigState.walletAddress || swigState.pda
        : eoaAddress;
    void refreshBalances(balAddr);
  }, [unlocked, eoaAddress, activeMode, swigState.deployed, swigState.walletAddress, swigState.pda, refreshBalances]);

  // Smart default signer (zero guesswork): pick Swig PDA automatically only when its wallet holds >= 0.005 SOL;
  // otherwise keep EOA active so users immediately see & trade their funded assets on dApps like jup.ag.
  useEffect(() => {
    if (!unlocked || !eoaAddress || !swigState.deployed || !swigState.walletAddress) return;
    if (autoModePickedRef.current === eoaAddress) return;
    autoModePickedRef.current = eoaAddress;
    let alive = true;
    const conn = new Connection(effectiveRpc, "confirmed");
    conn
      .getBalance(new PublicKey(swigState.walletAddress), "confirmed")
      .then((lamports) => {
        if (alive && lamports >= 5_000_000) {
          setActiveMode("swig");
        } else if (alive) {
          setActiveMode("eoa");
        }
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [unlocked, eoaAddress, swigState.deployed, swigState.walletAddress, effectiveRpc]);

  useEffect(() => {
    if (!unlocked || !eoaAddress) return;
    void refreshPolicyState(eoaAddress);
  }, [unlocked, eoaAddress, refreshPolicyState]);

  useEffect(() => {
    if (mode !== "popup" || !unlocked) return;
    const rootRole = swigState.roles.find((r) => r.isRoot) ?? swigState.roles[0];
    void sendPopupMsg({
      type: "swig:setSignerMode",
      mode: activeMode === "swig" && swigState.deployed && swigState.walletAddress ? "swig" : "eoa",
      swigAddress: swigState.deployed ? swigState.pda : null,
      swigWalletAddress: swigState.deployed ? swigState.walletAddress : null,
      roleId: rootRole?.roleId ?? 0,
    });
  }, [mode, unlocked, activeMode, swigState.deployed, swigState.pda, swigState.walletAddress, swigState.roles]);

  const ensureSwigDeployed = useCallback(
    async (ownerAddr: string, kp: Keypair) => {
      if (!matrix.engines.swig || !ownerAddr) return;
      if (swigAutoDeployAttemptedRef.current.has(ownerAddr)) return;
      swigAutoDeployAttemptedRef.current.add(ownerAddr);
      try {
        const swigId = await deriveSwigIdFromOwner(ownerAddr);
        const pda = deriveSwigPdaFromId(swigId);
        const existing = await fetchSwigState(pda, effectiveRpc);
        if (existing.exists) {
          setSwigState({
            deployed: true,
            pda,
            swigIdHex: Array.from(swigId, (b) => b.toString(16).padStart(2, "0")).join(""),
            walletAddress: existing.walletAddress || pda,
            rentEstimateLamports: Number(EST_CREATE_SWIG_RENT_LAMPORTS),
            roles: existing.roles.map((r) => mapCoreRole(r, ownerAddr)),
            loading: false,
            error: null,
          });
          return;
        }
        const conn = new Connection(effectiveRpc, "confirmed");
        const balLamports = await conn.getBalance(kp.publicKey, "confirmed");
        if (balLamports < 4_000_000) {
          // Wait for funding — retry automatically once SOL arrives
          swigAutoDeployAttemptedRef.current.delete(ownerAddr);
          setStatusBanner({
            kind: "accent",
            text: `Swig PDA ready (${shortAddr(pda, 6, 4)}) — auto-deploys once funded ≥ 0.004 SOL`,
          });
          return;
        }
        setStatusBanner({ kind: "accent", text: `Auto-deploying Swig PDA ${shortAddr(pda, 6, 4)}…` });
        const built = await createSwig({
          payer: ownerAddr,
          rootAuthority: buildAuthorityInfo({ kind: "ed25519", pubkey: ownerAddr }),
          rpcUrl: effectiveRpc,
          format: "v0",
        });
        const signed = await signWireTransaction(built.wireBytes, kp);
        const sent = await sendAndConfirmWire(signed, effectiveRpc);
        setStatusBanner({
          kind: "accent",
          text: `Swig PDA live: ${shortAddr(pda, 6, 4)} (${shortAddr(sent.signature, 6, 4)})`,
        });
        void refreshPolicyState(ownerAddr);
      } catch (err) {
        swigAutoDeployAttemptedRef.current.delete(ownerAddr);
        setRulesError(err instanceof Error ? err.message : "Auto-deploy Swig failed");
      }
    },
    [effectiveRpc, matrix.engines.swig, refreshPolicyState],
  );

  useEffect(() => {
    if (!unlocked || watchOnly || !eoaAddress || !matrix.engines.swig) return;
    if (swigState.loading || swigState.deployed) return;
    if (portfolio.solBalance < 0.004) return;
    try {
      const kp = vaultRef.current!.getActiveKeypair();
      void ensureSwigDeployed(eoaAddress, kp);
    } catch {
      // vault locked
    }
  }, [unlocked, watchOnly, eoaAddress, matrix.engines.swig, swigState.loading, swigState.deployed, portfolio.solBalance, ensureSwigDeployed]);

  const syncVaultAccounts = useCallback(() => {
    try {
      const list = vaultRef.current!.listPublicAccounts();
      const actId = vaultRef.current!.getActiveAccountId();
      const acct = vaultRef.current!.getActiveAccount();
      setVaultAccounts(list);
      setActiveAccountId(actId);
      setEoaAddress(acct.pubkey);
      setWatchOnly(acct.kind === "watch");
      autoModePickedRef.current = null;
      return acct;
    } catch {
      return null;
    }
  }, []);

  const handleUnlock = async (password: string) => {
    setAuthBusy(true);
    setAuthError(null);
    try {
      await vaultRef.current!.unlock(password);
      const acct = syncVaultAccounts() ?? vaultRef.current!.getActiveAccount();
      setUnlocked(true);
      setStatusBanner(null);
      if (mode === "popup") void sendPopupMsg({ type: "swig:unlock", password });
      if (acct.kind !== "watch") {
        void ensureSwigDeployed(acct.pubkey, vaultRef.current!.getActiveKeypair());
      }
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : "Failed to unlock vault");
    } finally {
      setAuthBusy(false);
    }
  };

  const handleCreateVault = async (password: string, mnemonic?: string) => {
    setAuthBusy(true);
    setAuthError(null);
    try {
      if (mnemonic) {
        await vaultRef.current!.createWithMnemonic(password, mnemonic, "Main Wallet", 0);
      } else {
        await vaultRef.current!.createWithNewKeypair(password, "Main Wallet");
      }
      const acct = syncVaultAccounts() ?? vaultRef.current!.getActiveAccount();
      setVaultExists(true);
      setUnlocked(true);
      setStatusBanner({ kind: "accent", text: `Vault created: ${shortAddr(acct.pubkey, 6, 4)}` });
      if (mode === "popup") {
        void sendPopupMsg({ type: "swig:vaultUpdated" });
        void sendPopupMsg({ type: "swig:unlock", password });
      }
      void ensureSwigDeployed(acct.pubkey, vaultRef.current!.getActiveKeypair());
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : "Failed to create vault");
    } finally {
      setAuthBusy(false);
    }
  };

  const handleImportSeedPhrase = async (
    phrase: string,
    password: string,
    accountIndex: number,
    passphrase = "",
  ) => {
    setAuthBusy(true);
    setAuthError(null);
    try {
      await vaultRef.current!.createWithMnemonic(
        password,
        phrase,
        accountIndex === 0 ? "Main Wallet" : `Wallet ${accountIndex + 1}`,
        accountIndex,
        passphrase,
      );
      const acct = syncVaultAccounts() ?? vaultRef.current!.getActiveAccount();
      setVaultExists(true);
      setUnlocked(true);
      setStatusBanner({ kind: "accent", text: `Seed imported: ${shortAddr(acct.pubkey, 6, 4)}` });
      if (mode === "popup") {
        void sendPopupMsg({ type: "swig:vaultUpdated" });
        void sendPopupMsg({ type: "swig:unlock", password });
      }
      void ensureSwigDeployed(acct.pubkey, vaultRef.current!.getActiveKeypair());
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : "Invalid seed phrase");
    } finally {
      setAuthBusy(false);
    }
  };

  const handleImportSecretKey = async (secretInput: string, password: string) => {
    setAuthBusy(true);
    setAuthError(null);
    try {
      await vaultRef.current!.createWithSecretKey(password, secretInput, "Imported Key");
      const acct = syncVaultAccounts() ?? vaultRef.current!.getActiveAccount();
      setVaultExists(true);
      setUnlocked(true);
      setStatusBanner({ kind: "accent", text: `Imported: ${shortAddr(acct.pubkey, 6, 4)}` });
      if (mode === "popup") {
        void sendPopupMsg({ type: "swig:vaultUpdated" });
        void sendPopupMsg({ type: "swig:unlock", password });
      }
      void ensureSwigDeployed(acct.pubkey, vaultRef.current!.getActiveKeypair());
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : "Invalid secret key");
    } finally {
      setAuthBusy(false);
    }
  };

  const notifyBgVaultChanged = () => {
    if (mode === "popup") void sendPopupMsg({ type: "swig:reloadVault" });
  };

  const handleSelectAccount = async (accountId: string) => {
    await vaultRef.current!.setActiveAccount(accountId);
    const acct = syncVaultAccounts();
    notifyBgVaultChanged();
    if (acct) {
      setStatusBanner({ kind: "accent", text: `Switched: ${acct.label} (${shortAddr(acct.pubkey, 4, 4)})` });
      if (acct.kind !== "watch") {
        void ensureSwigDeployed(acct.pubkey, vaultRef.current!.getActiveKeypair());
      }
    }
  };

  const handleCreateNextAccount = async () => {
    const acct = await vaultRef.current!.deriveNextAccount();
    syncVaultAccounts();
    notifyBgVaultChanged();
    setStatusBanner({ kind: "accent", text: `Created: ${acct.label} (${shortAddr(acct.pubkey, 4, 4)})` });
    void ensureSwigDeployed(acct.pubkey, vaultRef.current!.getActiveKeypair());
  };

  const handleAddSeedAccount = async (phrase: string, accountIndex: number, passphrase = "", label?: string) => {
    const acct = await vaultRef.current!.addFromMnemonic(phrase, label, accountIndex, passphrase);
    syncVaultAccounts();
    notifyBgVaultChanged();
    setStatusBanner({ kind: "accent", text: `Added seed: ${acct.label} (${shortAddr(acct.pubkey, 4, 4)})` });
    void ensureSwigDeployed(acct.pubkey, vaultRef.current!.getActiveKeypair());
  };

  const handleAddKeyAccount = async (secretKey: string, label?: string) => {
    const acct = await vaultRef.current!.addKeypair(secretKey, label);
    syncVaultAccounts();
    notifyBgVaultChanged();
    setStatusBanner({ kind: "accent", text: `Imported key: ${acct.label} (${shortAddr(acct.pubkey, 4, 4)})` });
    void ensureSwigDeployed(acct.pubkey, vaultRef.current!.getActiveKeypair());
  };

  const handleAddWatchAccount = async (pubkey: string, label?: string) => {
    const acct = await vaultRef.current!.addWatchOnly(pubkey, label);
    syncVaultAccounts();
    notifyBgVaultChanged();
    setStatusBanner({ kind: "accent", text: `Watching: ${acct.label} (${shortAddr(acct.pubkey, 4, 4)})` });
  };

  const handleRemoveAccount = async (accountId: string) => {
    await vaultRef.current!.removeAccount(accountId);
    syncVaultAccounts();
    notifyBgVaultChanged();
  };

  const handleExportVaultBackup = async () => {
    const json = await vaultRef.current!.exportBackup();
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `savings-wallet-backup-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportWatchOnly = async (pubkey: string) => {
    setAuthBusy(true);
    setAuthError(null);
    try {
      const pk = new PublicKey(pubkey);
      setEoaAddress(pk.toBase58());
      setWatchOnly(true);
      setUnlocked(true);
      setStatusBanner(null);
    } catch {
      setAuthError("Invalid Solana public key.");
    } finally {
      setAuthBusy(false);
    }
  };

  const handleLock = () => {
    vaultRef.current!.lock();
    setUnlocked(false);
    setAccountsOpen(false);
    setVaultAccounts([]);
    setActiveAccountId("");
    setApproval(null);
    setStatusBanner(null);
    setTab("home");
    if (mode === "popup") void sendPopupMsg({ type: "swig:lock" });
  };

  const handleResetVault = async () => {
    await vaultRef.current!.clear();
    setVaultExists(false);
    setUnlocked(false);
    setEoaAddress("");
    setWatchOnly(false);
    setPortfolio(EMPTY_PORTFOLIO);
    setSwigState(EMPTY_SWIG);
    setStatusBanner(null);
    if (mode === "popup") void sendPopupMsg({ type: "swig:vaultUpdated" });
  };

  const previewWire = async (wire: Uint8Array, origin: string, rentLamports = 0, extraNote?: string) => {
    const summary = decodeTxSummary(wire);
    const mintInit = detectMintInitFromWire(wire);
    const sim = matrix.modules.txSim
      ? await simulateTx(wire, {
          rpcUrl: effectiveRpc,
          swigAddress: swigState.deployed ? swigState.pda : undefined,
        })
      : null;

    const previewSim: SimulationPreview | null = sim
      ? { ...mapSimResult(sim, eoaAddress || summary.feePayer), rentLamports }
      : {
          attempted: false,
          ok: true,
          err: null,
          unitsConsumed: null,
          feeLamports: 5_000,
          rentLamports,
          deltas: [],
          programs: summary.programIds,
          logs: [],
        };

    const autoSave = sim
      ? mapAutoSavePlan(
          buildAutoSavePlan({
            summary,
            sim,
            user: eoaAddress || summary.feePayer,
            enabled: matrix.modules.autoSave,
          }),
        )
      : null;

    setApproval({
      id: `local-${Date.now()}`,
      origin: extraNote ? `${origin} · ${extraNote}` : origin,
      kind: "inAppPreview",
      version: summary.version === 1 ? "v1" : summary.version === 0 ? "v0" : "legacy",
      wireBase64: encodeBase64(wire),
      wireBytes: summary.byteLength,
      maxWireBytes: summary.maxByteLength,
      signerCount: summary.numRequiredSignatures,
      existingSigCount: summary.preSignedIndexes.length,
      activeRoleLabel: activeMode === "swig" && swigState.deployed ? "Swig PDA role" : "Direct EOA signer",
      simulation: previewSim,
      autoSave,
      mintInit,
      createdAt: Date.now(),
    });
  };

  const handlePreviewSend = async (toAddress: string, amountSol: string) => {
    setSendBusy(true);
    setSendError(null);
    try {
      let resolvedTo = toAddress.trim();
      if (!isValidPubkey(resolvedTo)) {
        const res = await resolveDomainToOnion(resolvedTo, effectiveRpc);
        resolvedTo = res.owner;
      }
      const lamports = BigInt(Math.round(Number(amountSol) * 1e9));
      if (activeMode === "swig" && swigState.deployed && swigState.walletAddress) {
        const rootRole = swigState.roles.find((r) => r.isRoot) ?? swigState.roles[0];
        const wire = await buildDirectSolTransferTx({
          from: eoaAddress,
          to: resolvedTo,
          lamports,
          swigAddress: swigState.pda,
          roleId: rootRole?.roleId ?? 0,
          rpcUrl: effectiveRpc,
          format: "v0",
        });
        await previewWire(wire, `Swig Transfer → ${shortAddr(resolvedTo, 4, 4)}`);
        return;
      }
      const fromPk = new PublicKey(eoaAddress);
      const toPk = new PublicKey(resolvedTo);
      const conn = new Connection(effectiveRpc, "confirmed");
      const { blockhash } = await conn.getLatestBlockhash("confirmed");
      const msg = new TransactionMessage({
        payerKey: fromPk,
        recentBlockhash: blockhash,
        instructions: [SystemProgram.transfer({ fromPubkey: fromPk, toPubkey: toPk, lamports: Number(lamports) })],
      }).compileToV0Message();
      const wire = new VersionedTransaction(msg).serialize();
      await previewWire(wire, `Savings Wallet → ${shortAddr(resolvedTo, 4, 4)}`);
    } catch (err) {
      setSendError(err instanceof Error ? err.message : "Failed to build transfer");
    } finally {
      setSendBusy(false);
    }
  };

  const handleQuickSwapLock = async () => {
    if (!eoaAddress) return;
    setSwapLockBusy(true);
    setSwapLockStatus(null);
    try {
      const res = await fetch("https://jup.lping.fun/api/build-tx", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          user: eoaAddress,
          inputMint: WSOL_MINT,
          outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
          amount: "50000000",
          inBps: 45,
          outBps: 45,
          slippageBps: 50,
          tierId: "adaptive-12y-1032",
          txFormat: "v1",
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        error?: string;
        v1WireBase64?: string;
        setupRequired?: boolean;
        rakePositionsReady?: { in?: boolean; out?: boolean };
        disclosure?: { estimatedRentLamports?: string };
      };
      const ready = json.rakePositionsReady;
      if (json.setupRequired || json.error === "RAKE_SETUP_REQUIRED" || ready?.in === false || ready?.out === false) {
        const side = ready?.in === true && ready.out === false ? "USDC" :
          ready?.out === true && ready.in === false ? "SOL" : "SOL/USDC";
        throw new Error(`${side} lock needs LP setup. Nothing signed.`);
      }
      if (!res.ok || !json.ok || !json.v1WireBase64) {
        throw new Error(json.error ?? `jup.lping.fun returned HTTP ${res.status}`);
      }
      // This shortcut always requests 45/45. Never preview a partial or unverified lock.
      if (ready?.in !== true || ready.out !== true) {
        throw new Error("Couldn’t verify both locks. Nothing signed.");
      }
      const rentLam = Number(json.disclosure?.estimatedRentLamports ?? "0") || 0;
      await previewWire(decodeBase64(json.v1WireBase64), "https://jup.lping.fun", rentLam, "45/45 lock");
    } catch (err) {
      setSwapLockStatus(err instanceof Error ? err.message : "Could not build 0x81 swap-lock tx");
    } finally {
      setSwapLockBusy(false);
    }
  };

  const handleCreateSwig = async () => {
    setBusyPreset("create");
    setRulesError(null);
    try {
      const built = await createSwig({
        payer: eoaAddress,
        rootAuthority: buildAuthorityInfo({ kind: "ed25519", pubkey: eoaAddress }),
        rpcUrl: effectiveRpc,
        format: "v0",
      });
      await previewWire(
        built.wireBytes,
        "Swig Program (create)",
        Number(built.estimatedRentLamports),
      );
    } catch (err) {
      setRulesError(err instanceof Error ? err.message : "Failed to build Swig create tx");
    } finally {
      setBusyPreset(null);
    }
  };

  const handleAddPreset = async (preset: RulePresetId) => {
    if (!swigState.deployed) return;
    setBusyPreset(preset);
    setRulesError(null);
    try {
      const tempSession = Keypair.generate();
      const built = await buildAddRoleTx({
        swigAddress: swigState.pda,
        payer: eoaAddress,
        actingRoleId: swigState.roles.find((r) => r.isRoot)?.roleId ?? 0,
        newAuthorityInfo: buildAuthorityInfo({
          kind: preset === "session_24h" ? "ed25519_session" : "ed25519",
          pubkey: tempSession.publicKey.toBase58(),
        }),
        actions: buildActionsFromPreset(presetToCore(preset)),
        rpcUrl: effectiveRpc,
        format: "v0",
      });
      await previewWire(
        built.wireBytes,
        `Swig Rule (${preset})`,
        0,
        `Delegate ${shortAddr(tempSession.publicKey.toBase58(), 4, 4)}`,
      );
    } catch (err) {
      setRulesError(err instanceof Error ? err.message : "Failed to build add-role tx");
    } finally {
      setBusyPreset(null);
    }
  };

  const handleRevokeRole = async (roleId: number) => {
    if (!swigState.deployed) return;
    setBusyPreset(roleId);
    setRulesError(null);
    try {
      const built = await buildRemoveRoleTx({
        swigAddress: swigState.pda,
        payer: eoaAddress,
        actingRoleId: swigState.roles.find((r) => r.isRoot)?.roleId ?? 0,
        roleToRemoveId: roleId,
        rpcUrl: effectiveRpc,
        format: "v0",
      });
      await previewWire(built.wireBytes, `Swig Revoke Role #${roleId}`);
    } catch (err) {
      setRulesError(err instanceof Error ? err.message : "Failed to build revoke-role tx");
    } finally {
      setBusyPreset(null);
    }
  };

  const handleGrantApp = async (appId: string) => {
    if (!swigState.deployed) return;
    const scope = appScopes.find((s) => s.appId === appId);
    if (!scope || scope.available === false || !validateAppSessionRequest(appId, scope.origin).ok) return;
    setRulesError(null);
    try {
      const sessionKp = Keypair.generate();
      const built = await buildAddRoleTx({
        swigAddress: swigState.pda,
        payer: eoaAddress,
        actingRoleId: swigState.roles.find((r) => r.isRoot)?.roleId ?? 0,
        newAuthorityInfo: buildAuthorityInfo({
          kind: "ed25519_session",
          pubkey: sessionKp.publicKey.toBase58(),
        }),
        actions: buildActionsFromPreset("session_24h", {
          solCapLamports: BigInt(scope.dailySolCapLamports),
          programIds: scope.programs.filter((p) => p !== HOLOSOL_TREASURY),
        }),
        rpcUrl: effectiveRpc,
        format: "v0",
      });
      await previewWire(
        built.wireBytes,
        `Grant ${scope.label}`,
        0,
        `${(scope.dailySolCapLamports / 1e9).toFixed(2)} SOL/24h`,
      );
    } catch (err) {
      setRulesError(err instanceof Error ? err.message : "Failed to build scoped session tx");
    }
  };

  const handleXnftBridgeRequest = useCallback(
    async ({ app, origin, request, reply }: XnftBridgeHandlerParams) => {
      if (request.method === "getStatus") {
        reply(true, {
          connected: unlocked && Boolean(eoaAddress),
          publicKey: unlocked ? eoaAddress : null,
          swigAddress: swigState.deployed ? swigState.pda : null,
          supportsTransactionV1: true,
        });
        return;
      }
      if (request.method === "disconnect") {
        reply(true, { disconnected: true });
        return;
      }
      if (!unlocked || !eoaAddress) {
        reply(false, undefined, "Unlock Savings Wallet first");
        return;
      }
      if (request.method === "connect") {
        reply(true, { publicKey: eoaAddress, swigAddress: swigState.deployed ? swigState.pda : null });
        return;
      }
      if (request.params?.expectedAccount !== undefined && request.params.expectedAccount !== eoaAddress) {
        reply(false, undefined, "Selected account changed. Reconnect and try again.");
        return;
      }
      if (pendingXnftReplyRef.current) {
        reply(false, undefined, "Finish the current request first.");
        return;
      }
      pendingXnftAccountRef.current = eoaAddress;
      // Route signing / session requests directly through ApprovalView (with deltas + Auto-Save!)
      pendingXnftReplyRef.current = reply;
      if (request.method === "signMessage") {
        const msgB64 = request.params?.messageBase64 ?? "";
        let msgText = "(binary payload)";
        try {
          msgText = new TextDecoder().decode(decodeBase64(msgB64));
        } catch {
          msgText = msgB64;
        }
        setApproval({
          id: request.id,
          origin,
          kind: "signMessage",
          version: "legacy",
          wireBytes: msgB64 ? decodeBase64(msgB64).length : 0,
          maxWireBytes: 4096,
          signerCount: 1,
          existingSigCount: 0,
          messageText: msgText,
          simulation: null,
          createdAt: Date.now(),
        });
        return;
      }
      if (request.method === "requestAppSession") {
        const check = validateAppSessionRequest(request.params?.appId ?? app.id, origin);
        if (!check.ok) {
          pendingXnftReplyRef.current = null;
          reply(false, undefined, check.error);
          return;
        }
        setApproval({
          id: request.id,
          origin,
          kind: "signMessage",
          version: "legacy",
          wireBytes: 0,
          maxWireBytes: 4096,
          signerCount: 1,
          existingSigCount: 0,
          messageText: `Grant ${check.scope.sessionDurationLabel} session (${check.scope.solRecurringCapUi}) to ${check.scope.name}${check.originWarning ? ` — WARNING: ${check.originWarning}` : ""}`,
          simulation: null,
          createdAt: Date.now(),
        });
        return;
      }
      const txB64 = request.params?.txBase64 ?? request.params?.txsBase64?.[0];
      if (!txB64) {
        pendingXnftReplyRef.current = null;
        reply(false, undefined, "Missing transaction bytes");
        return;
      }
      try {
        await previewWire(decodeBase64(txB64), origin, 0, app.shortName);
      } catch (err) {
        pendingXnftReplyRef.current = null;
        reply(false, undefined, err instanceof Error ? err.message : "Failed to parse transaction");
      }
    },
    [unlocked, eoaAddress, swigState.deployed, swigState.pda],
  );

  const handleApprove = async (opts?: {
    enableOriginAutoApprove?: boolean;
    unlockPassword?: string;
    registerDomainQuote?: AllDomainsQuote | null;
    autoSave?: boolean;
    autoSaveInBps?: number;
    feePayerPubkey?: string;
    replacementId?: string;
  }) => {
    if (!approval) return;
    setApprovalBusy(true);
    setApprovalError(null);
    try {
      if (extApprovalId) {
        let buyerPk = eoaAddress;
        if (opts?.unlockPassword) {
          const st = await sendPopupMsg<PopupBackgroundState & { ok?: boolean; error?: string }>({
            type: "swig:unlock",
            password: opts.unlockPassword,
          });
          if (!st?.unlocked) {
            throw new Error(st?.error ?? "Incorrect vault password");
          }
          setExtLocked(false);
          setExtFeePayer(st.activePubkey ?? null);
          setExtFeePayerOptions(st.feePayerOptions ?? []);
          if (st.activePubkey) buyerPk = st.activePubkey;
        }
        const resp = await sendPopupMsg<{
          ok?: boolean;
          locked?: boolean;
          replacement?: RequotePreview;
          error?: string;
          result?: {
            directBroadcast?: boolean;
            replacement?: boolean;
            signature?: string;
            slot?: number;
            solscanUrl?: string;
            autoSaved?: boolean;
            autoSaveLamports?: string;
            autoSaveReusedPos?: boolean;
            autoSaveFallback?: string;
          };
        }>({
          type: "swig:resolveApproval",
          id: extApprovalId,
          approved: true,
          ...(opts?.enableOriginAutoApprove ? { enableAutoApprove: true } : {}),
          ...(typeof opts?.autoSave === "boolean" ? { autoSave: opts.autoSave } : {}),
          ...(typeof opts?.autoSaveInBps === "number" ? { autoSaveInBps: opts.autoSaveInBps } : {}),
          ...(opts?.feePayerPubkey ? { feePayerPubkey: opts.feePayerPubkey } : {}),
          ...(opts?.replacementId ? {replacementId:opts.replacementId}:{}),
        });
        if(resp?.replacement){setReplacement(resp.replacement);return;}
        if (!resp?.ok) {
          if(opts?.replacementId) setReplacement(null);
          if (resp?.locked) setExtLocked(true);
          throw new Error(resp?.error ?? "Background worker rejected approval");
        }
        if (opts?.registerDomainQuote && buyerPk) {
          const built = await buildAllDomainsRegisterTx(opts.registerDomainQuote, buyerPk, effectiveRpc, true);
          const regResp = await sendPopupMsg<{ ok?: boolean; signature?: string; error?: string }>({
            type: "swig:signAndSendWire",
            wireBase64: encodeBase64(built.wireBytes),
          });
          if (!regResp?.ok) {
            throw new Error(`Approved tx, but domain register failed: ${regResp?.error ?? "unknown error"}`);
          }
        }
        if (resp.result?.directBroadcast && resp.result.signature) {
          setConfirmedTx({
            signature: resp.result.signature,
            slot: resp.result.slot,
            solscanUrl: resp.result.solscanUrl ?? `https://solscan.io/tx/${resp.result.signature}`,
            replacement:resp.result.replacement,
            autoSaved: resp.result.autoSaved,
            autoSaveLamports: resp.result.autoSaveLamports,
            autoSaveReusedPos: resp.result.autoSaveReusedPos,
            autoSaveFallback: resp.result.autoSaveFallback,
          });
          return;
        }
        window.close();
        return;
      }

      if (pendingXnftReplyRef.current && pendingXnftAccountRef.current !== eoaAddress) {
        handleReject();
        return;
      }
      if (approval.kind === "signMessage") {
        const reply = pendingXnftReplyRef.current;
        pendingXnftReplyRef.current = null;
        reply?.(true, { approved: true, publicKey: eoaAddress });
        setApproval(null);
        return;
      }

      if (!approval.wireBase64) throw new Error("No transaction wire bytes attached.");
      const kp = vaultRef.current!.getActiveKeypair();
      const signedWire = await signWireTransaction(decodeBase64(approval.wireBase64), kp);
      const result = await sendAndConfirmWire(signedWire, effectiveRpc);
      let regNote = "";
      if (opts?.registerDomainQuote) {
        const built = await buildAllDomainsRegisterTx(opts.registerDomainQuote, eoaAddress, effectiveRpc, true);
        const signedReg = await signWireTransaction(built.wireBytes, kp);
        const regSent = await sendAndConfirmWire(signedReg, effectiveRpc);
        regNote = ` + ${opts.registerDomainQuote.domain} (${shortAddr(regSent.signature, 6, 4)})`;
      }
      const xnftReply = pendingXnftReplyRef.current;
      pendingXnftReplyRef.current = null;
      xnftReply?.(true, {
        signature: result.signature,
        signedTxBase64: encodeBase64(signedWire),
      });
      setStatusBanner({
        kind: "accent",
        text: `Confirmed (${result.slot}): ${shortAddr(result.signature, 8, 6)}${regNote}`,
      });
      setApproval(null);
      setTab("home");
      void refreshBalances(eoaAddress);
      void refreshPolicyState(eoaAddress);
    } catch (err) {
      setApprovalError(err instanceof Error ? err.message : "Failed to sign & broadcast transaction");
    } finally {
      setApprovalBusy(false);
    }
  };

  const handleRegisterDomain = async (quote: AllDomainsQuote) => {
    if (!unlocked || !eoaAddress) {
      setStatusBanner({ kind: "danger", text: "Unlock Savings Wallet to register domains." });
      return;
    }
    try {
      const built = await buildAllDomainsRegisterTx(quote, eoaAddress, effectiveRpc, true);
      await previewWire(
        built.wireBytes,
        `AllDomains · ${quote.domain}`,
        0,
        `${quote.priceUi} + ${quote.rakeUi} ${quote.mintSymbol} (10% 70/10/10/10)`,
      );
    } catch (err) {
      setStatusBanner({
        kind: "danger",
        text: err instanceof Error ? err.message : "Failed to build domain registration tx",
      });
    }
  };

  const handleSubmitReview = async ({
    xnft,
    rating,
    uri,
  }: {
    xnft: OnchainXnftRecord;
    rating: number;
    uri: string;
  }) => {
    if (!unlocked || !eoaAddress) {
      setStatusBanner({ kind: "danger", text: "Unlock Savings Wallet to post an on-chain review." });
      return;
    }
    try {
      const built = await buildSubmitReviewTx({
        xnft,
        author: eoaAddress,
        rating,
        uri,
        rpcUrl: effectiveRpc,
      });
      await previewWire(
        built.wireBytes,
        `Coral xNFT Review · ${xnft.name}`,
        0,
        `${rating}★${built.needsInstall ? " + install PDA" : ""}`,
      );
    } catch (err) {
      setStatusBanner({
        kind: "danger",
        text: err instanceof Error ? err.message : "Failed to build Coral review tx",
      });
    }
  };

  const handleReject = () => {
    if (extApprovalId) {
      void sendPopupMsg({ type: "swig:resolveApproval", id: extApprovalId, approved: false }).then(() => {
        window.close();
      });
      return;
    }
    const xnftReply = pendingXnftReplyRef.current;
    pendingXnftReplyRef.current = null;
    xnftReply?.(false, undefined, "User rejected request");
    setApproval(null);
    setExtApprovalId(null);
    setApprovalError(null);
  };

  const pinnedContacts: PinnedContact[] = useMemo(() => {
    if (!unlocked) return [];
    const list: PinnedContact[] = [];
    const seen = new Set<string>();
    const push = (label: string, address: string | undefined, accent = false) => {
      if (!address || seen.has(address)) return;
      seen.add(address);
      list.push({ label, address, accent });
    };
    if (activeMode === "swig") {
      if (eoaAddress) push("My EOA", eoaAddress, true);
      if (swigState.deployed && swigState.walletAddress) push("My Swig", swigState.walletAddress);
    } else {
      if (swigState.deployed && swigState.walletAddress) push("My Swig", swigState.walletAddress, true);
      if (eoaAddress) push("My EOA", eoaAddress);
    }
    try {
      const accts = vaultRef.current?.getUnlockedPayload().accounts ?? [];
      for (const a of accts) {
        if (a.pubkey && a.pubkey !== eoaAddress) push(a.label || "Other EOA", a.pubkey);
        if (a.swigAddress && a.swigAddress !== swigState.walletAddress) {
          push(`${a.label || "Other"} Swig`, a.swigAddress);
        }
      }
    } catch {
      // watch-only or locked
    }
    return list;
  }, [unlocked, activeMode, eoaAddress, swigState.deployed, swigState.walletAddress]);

  const showSideColumn = mode === "pwa" && tab !== "xnfts";

  return (
    <div className={`sw-shell ${mode === "popup" ? "sw-shell--popup" : ""}`}>
      <TopBar
        mode={mode}
        unlocked={unlocked}
        modulesOpen={modulesOpen}
        onToggleModules={() => setModulesOpen((v) => !v)}
        onLock={handleLock}
        onResetBrand={() => {
          setApproval(null);
          setTab("home");
        }}
      />

      <main
        className={`sw-stage ${
          mode === "popup"
            ? "sw-stage--popup"
            : tab === "xnfts"
              ? "sw-stage--xnft"
              : !showSideColumn
                ? "sw-stage--solo"
                : ""
        }`}
      >
        <div className="sw-primary-col">
          {modulesOpen && (
            <ModulesDrawer
              matrix={matrix}
              activeCount={activeCount}
              rpcUrl={rpcUrl}
              autoApprove={autoApproveHook.state}
              caLinksEnabled={caLinksEnabled}
              caLinksBusy={caLinksBusy}
              caLinksError={caLinksError}
              onToggleCaLinks={mode === "popup" ? toggleCaLinks : undefined}
              onToggleEngine={toggleEngine}
              onToggleModule={toggleModule}
              onToggleGlobalAutoApprove={(en) => autoApproveHook.setGlobalAutoApprove(en)}
              onRevokeAutoApproveOrigin={(orig) => autoApproveHook.setOriginAutoApprove(orig, false)}
              onRevokeAllAutoApprove={() => autoApproveHook.revokeAll()}
              onReset={resetMatrix}
              onClose={() => setModulesOpen(false)}
              onRpcChange={(next) => setRpcUrl(next)}
            />
          )}

          {statusBanner && !approval && (
            <div className={`sw-alert ${statusBanner.kind === "danger" ? "sw-alert--danger" : "sw-alert--accent"}`}>
              {statusBanner.text}
            </div>
          )}

          {!booted ? (
            <section className="sw-card">
              <div className="sw-row-sub">Loading vault…</div>
            </section>
          ) : approval ? (
            <ApprovalView
              request={
                extApprovalId && extSignerMode === "swig" && extSwigWallet && approval.kind !== "signMessage"
                  ? {
                      ...approval,
                      activeRoleLabel: `Swig PDA · ${shortAddr(extSwigWallet, 4, 4)} (direct RPC)`,
                    }
                  : approval
              }
              txSimEnabled={matrix.modules.txSim}
              autoSaveEnabled={matrix.modules.autoSave}
              showAutoSave={Boolean(
                extApprovalId &&
                  extSignerMode === "swig" &&
                  approval.kind !== "signMessage" &&
                  !approval.simulation?.programs.includes("ETZVHjJsKTN6xdByfuEmaNmxmYDzpp8LmiTzpNqX4AnQ") &&
                  !/lping\.fun/i.test(approval.origin),
              )}
              rpcUrl={effectiveRpc}
              readOnly={watchOnly}
              setupRequired={Boolean(extApprovalId && !vaultExists)}
              extLocked={Boolean(extApprovalId && extLocked)}
              directBroadcastSwig={Boolean(
                extApprovalId &&
                  extSignerMode === "swig" &&
                  approval.kind !== "signMessage",
              )}
              replacement={replacement}
              feePayerAddress={extFeePayer}
              feePayerOptions={extFeePayerOptions}
              confirmedTx={confirmedTx}
              originAutoApproved={autoApproveHook.isOriginAllowed(approval.origin)}
              onToggleAutoSave={(next) => {
                if (next !== matrix.modules.autoSave) toggleModule("autoSave");
              }}
              busy={approvalBusy}
              error={watchOnly ? "Watch-only wallet — preview only (cannot sign)." : approvalError}
              onApprove={(opts) => {
                if (!extApprovalId && opts?.enableOriginAutoApprove) {
                  autoApproveHook.setOriginAutoApprove(approval.origin, true);
                }
                if (!watchOnly) void handleApprove(opts);
              }}
              onReject={handleReject}
              onDone={() => window.close()}
              onSwitchToEoa={async () => {
                if (!extApprovalId || approvalBusy) return;
                setApprovalBusy(true);
                const changed = await sendPopupMsg<PopupBackgroundState>({ type: "swig:setSignerMode", mode: "eoa" });
                if (changed?.signerMode !== "eoa") {
                  setApprovalError("Could not switch to EOA. Retry or reject this request.");
                  setApprovalBusy(false);
                  return;
                }
                await sendPopupMsg({ type: "swig:resolveApproval", id: extApprovalId, approved: false,
                  error: "Switched to EOA. Reconnect and request a new transaction." });
                window.close();
              }}
            />
          ) : !unlocked && tab !== "xnfts" ? (
            <>
              <LiveCountersStrip apiBase={mode === "popup" ? "https://wallet.lping.fun" : ""} />
              <div style={{ display: "flex", justifyContent: "flex-end" }}>
                <button
                  type="button"
                  className="sw-btn sw-btn--xs sw-btn--accent-outline"
                  onClick={() => setTab("xnfts")}
                >
                  Browse {xnfts.length || 35} xNFTs →
                </button>
              </div>
              <OnboardingView
                vaultExists={vaultExists}
                busy={authBusy}
                error={authError}
                onUnlock={handleUnlock}
                onCreateVault={handleCreateVault}
                onImportSeedPhrase={handleImportSeedPhrase}
                onImportSecretKey={handleImportSecretKey}
                onImportWatchOnly={handleImportWatchOnly}
                onResetVault={vaultExists ? () => void handleResetVault() : undefined}
              />
            </>
          ) : !unlocked && tab === "xnfts" ? (
            <>
              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <nav className="sw-tabs" style={{ flex: 1, gridTemplateColumns: "repeat(2, 1fr)" }} aria-label="Wallet views">
                  <button type="button" className="sw-tab" onClick={() => setTab("home")}>
                    Unlock
                  </button>
                  <button type="button" className="sw-tab sw-tab--active" onClick={() => setTab("xnfts")}>
                    <span>xNFTs</span>
                    <span className="sw-tab-count tnum">{xnfts.length || 35}</span>
                  </button>
                </nav>
                <button
                  type="button"
                  className={`sw-btn sw-btn--sm ${xnftOuijaOpen ? "sw-btn--accent-outline" : ""}`}
                  style={{ height: 40, fontSize: 11, padding: "0 10px" }}
                  onClick={() => setXnftOuijaOpen((v) => !v)}
                >
                  Domains · Tor
                </button>
              </div>
              {xnftOuijaOpen && (
                <OuijaPanel
                  walletAddress={eoaAddress || undefined}
                  rpcUrl={effectiveRpc}
                  tor={torHook.tor}
                  onToggleTor={torHook.setEnabled}
                  onToggleTor2web={torHook.setTor2webFallback}
                  compact
                />
              )}
              <XnftLauncherView
                entries={xnfts}
                loading={xnftsLoading}
                activeApp={activeXnft}
                autoSaveOn={matrix.modules.autoSave}
                onSelectApp={setActiveXnft}
                onBridgeRequest={(params) => void handleXnftBridgeRequest(params)}
                onSubmitReview={unlocked && eoaAddress ? (p) => void handleSubmitReview(p) : undefined}
              />
            </>
          ) : (
            <>
              <nav className="sw-tabs" aria-label="Wallet views">
                <button
                  type="button"
                  className={`sw-tab ${tab === "home" ? "sw-tab--active" : ""}`}
                  onClick={() => setTab("home")}
                >
                  Wallet
                </button>
                <button
                  type="button"
                  className={`sw-tab ${tab === "xnfts" ? "sw-tab--active" : ""}`}
                  onClick={() => setTab("xnfts")}
                >
                  <span>xNFTs</span>
                  <span className="sw-tab-count tnum">{xnfts.length || 35}</span>
                </button>
                <button
                  type="button"
                  className={`sw-tab ${tab === "rules" ? "sw-tab--active" : ""}`}
                  onClick={() => setTab("rules")}
                >
                  Rules
                </button>
                <button
                  type="button"
                  className={`sw-tab ${tab === "send" ? "sw-tab--active" : ""}`}
                  disabled={watchOnly}
                  onClick={() => setTab("send")}
                >
                  Send
                </button>
              </nav>

              {tab === "xnfts" && (
                <XnftLauncherView
                  entries={xnfts}
                  loading={xnftsLoading}
                  activeApp={activeXnft}
                  autoSaveOn={matrix.modules.autoSave}
                  onSelectApp={setActiveXnft}
                  onBridgeRequest={(params) => void handleXnftBridgeRequest(params)}
                  onSubmitReview={unlocked && eoaAddress ? (p) => void handleSubmitReview(p) : undefined}
                />
              )}

              {tab === "home" && (
                <>
                  <LiveCountersStrip
                    walletAddress={activeMode === "swig" ? (swigState.deployed ? swigState.walletAddress || swigState.pda || "" : "") : eoaAddress}
                    apiBase={mode === "popup" ? "https://wallet.lping.fun" : ""}
                  />
                  <WalletHomeView
                  eoaAddress={eoaAddress}
                  swigState={swigState}
                  activeMode={activeMode}
                  watchOnly={watchOnly}
                  portfolio={portfolio}
                  modules={matrix.modules}
                  swigEngineOn={matrix.engines.swig}
                  swapLockBusy={swapLockBusy}
                  swapLockStatus={swapLockStatus}
                  accountLabel={vaultAccounts.find((a) => a.id === activeAccountId)?.label}
                  accountCount={vaultAccounts.length || 1}
                  onOpenAccounts={vaultAccounts.length > 0 ? () => setAccountsOpen((v) => !v) : undefined}
                  onSelectMode={setActiveMode}
                  onOpenSend={() => setTab("send")}
                  onOpenRules={() => setTab("rules")}
                  onRefresh={() => void refreshBalances(eoaAddress)}
                  onQuickSwapLock={matrix.modules.swapLock ? () => void handleQuickSwapLock() : undefined}
                />
                {accountsOpen && vaultAccounts.length > 0 && (
                  <AccountSwitcher
                    accounts={vaultAccounts}
                    activeAccountId={activeAccountId}
                    hasHdSeed={vaultAccounts.some((a) => a.hasMnemonic)}
                    onSelect={handleSelectAccount}
                    onCreateNext={handleCreateNextAccount}
                    onAddSeed={handleAddSeedAccount}
                    onAddKey={handleAddKeyAccount}
                    onAddWatch={handleAddWatchAccount}
                    onRemove={handleRemoveAccount}
                    onRevealSecret={(id) => {
                      try {
                        return vaultRef.current!.exportAccountSecret(id);
                      } catch {
                        return null;
                      }
                    }}
                    onExportBackup={handleExportVaultBackup}
                    onClose={() => setAccountsOpen(false)}
                  />
                )}
                <OuijaPanel
                  walletAddress={eoaAddress}
                  rpcUrl={effectiveRpc}
                  tor={torHook.tor}
                  onToggleTor={torHook.setEnabled}
                  onToggleTor2web={torHook.setTor2webFallback}
                  onRegisterDomain={(q) => void handleRegisterDomain(q)}
                />
                </>
              )}

              {tab === "rules" && (
                <>
                  <RulesView
                    engines={matrix.engines}
                    rulePresetsEnabled={matrix.modules.rulePresets}
                    swigState={swigState}
                    squadsState={squadsState}
                    watchOnly={watchOnly}
                    busyPreset={busyPreset}
                    error={rulesError}
                    onCreateSwig={() => void handleCreateSwig()}
                    onAddPreset={(preset) => void handleAddPreset(preset)}
                    onRevokeRole={(roleId) => void handleRevokeRole(roleId)}
                  />
                  {matrix.engines.swig && (
                    <ConnectedAppsCard
                      apps={appScopes}
                      swigDeployed={swigState.deployed}
                      watchOnly={watchOnly}
                      onGrantApp={(appId) => void handleGrantApp(appId)}
                    />
                  )}
                </>
              )}

              {tab === "send" && (
                <SendView
                  solBalance={portfolio.solBalance}
                  pinnedContacts={pinnedContacts}
                  busy={sendBusy}
                  error={sendError}
                  onPreviewSend={handlePreviewSend}
                  onCancel={() => setTab("home")}
                />
              )}
            </>
          )}
        </div>

        {showSideColumn && (
          <aside className="sw-side-col" aria-label="Install and program proof">
            <ExtensionCard />
            <section className="sw-card" aria-label="Custody summary">
              <div className="sw-card-head">
                <h2 className="sw-card-title">Security</h2>
                <span className="sw-badge sw-badge--accent">Verified</span>
              </div>
              <div className="sw-kv-list">
                <div className="sw-kv">
                  <span className="sw-kv-k">Program</span>
                  <span className="sw-kv-v mono">{shortAddr(SWIG_PROGRAM_ID, 6, 4)}</span>
                </div>
                <div className="sw-kv">
                  <span className="sw-kv-k">Encryption</span>
                  <span className="sw-kv-v mono">AES-256-GCM</span>
                </div>
                <div className="sw-kv">
                  <span className="sw-kv-k">KDF</span>
                  <span className="sw-kv-v mono">PBKDF2 · 600k</span>
                </div>
                <div className="sw-kv">
                  <span className="sw-kv-k">Wire formats</span>
                  <span className="sw-kv-v mono">0x81 · 0x80 · Legacy</span>
                </div>
              </div>
            </section>
          </aside>
        )}
      </main>

      {mode === "pwa" && (
        <footer className="sw-footer">
          <a href="https://lping.fun">lping.fun</a>
          <a href="https://jup.lping.fun">jup.lping.fun</a>
          <a href="https://holosol.xyz">holosol.xyz</a>
          <a href="https://torosol.fun">torosol.fun</a>
          <a href="/privacy">Privacy</a>
          <a href="/llms.txt">llms.txt</a>
          <a href="/openapi.json">openapi.json</a>
        </footer>
      )}
    </div>
  );
}
