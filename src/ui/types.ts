export type AppTab = "home" | "xnfts" | "rules" | "send";
export type ActiveAccountMode = "swig" | "eoa";
export type WalletMode = "pwa" | "popup";
export type TxWireVersion = "legacy" | "v0" | "v1";
export type RulePresetId = "daily_sol" | "swap_lock_only" | "session_24h" | "recovery";

export interface EnginesConfig {
  swig: boolean;
  squads: boolean;
}

export interface ModulesConfig {
  txSim: boolean;
  autoSave: boolean;
  rulePresets: boolean;
  swapLock: boolean;
  gobbler: boolean;
}

export interface MatrixConfig {
  engines: EnginesConfig;
  modules: ModulesConfig;
}

export interface VaultMeta {
  exists: boolean;
  unlocked: boolean;
  watchOnly: boolean;
  publicKey: string;
  swigIdHex?: string;
  swigPda?: string;
  squadsPda?: string;
  rpcUrl: string;
  createdAt?: number;
}

export interface TokenBalanceRow {
  mint: string;
  symbol: string;
  name: string;
  decimals: number;
  amountUi: number;
  amountRaw: string;
  usdValue: number | null;
  priceUsd: number | null;
  program: "spl" | "t22";
  isNft: boolean;
  isOrcaPosition?: boolean;
  highlight?: "torosol" | "orca_locked";
  tokenAccount: string;
  logoUrl?: string | null;
}

export interface WalletPortfolio {
  address: string;
  solBalance: number;
  solLogoUrl?: string | null;
  solPriceUsd: number | null;
  solUsd: number | null;
  totalUsd: number | null;
  tokens: TokenBalanceRow[];
  nfts: TokenBalanceRow[];
  loading: boolean;
  error: string | null;
  asOf: number | null;
}

export interface DecodedSwigRole {
  roleId: number;
  authorityType: "Ed25519" | "secp256r1" | "Unknown";
  authorityPubkey: string;
  isCurrentSigner: boolean;
  isRoot: boolean;
  solLimitRemainingLamports: string | null;
  solLimitMaxLamports: string | null;
  solLimitWindowSlots: number | null;
  allowedPrograms: string[];
  expirySlot: number | null;
  actionsSummary: string[];
}

export interface SwigAccountState {
  deployed: boolean;
  pda: string;
  swigIdHex: string;
  walletAddress: string;
  rentEstimateLamports: number;
  roles: DecodedSwigRole[];
  loading: boolean;
  error: string | null;
}

export interface SquadsAccountState {
  deployed: boolean;
  pda: string;
  owner: string | null;
  lamports: number;
  dataLen: number;
  verifiedProgram: boolean;
  loading: boolean;
  error: string | null;
}

export interface SimDelta {
  label: string;
  symbol: string;
  mint?: string;
  deltaUi: number;
  deltaAtomic?: string;
  decimals?: number;
  isRisk?: boolean;
}

export interface SimulationPreview {
  attempted: boolean;
  ok: boolean;
  err: string | null;
  unitsConsumed: number | null;
  feeLamports: number;
  rentLamports: number;
  deltas: SimDelta[];
  programs: string[];
  logs: string[];
}

export type AutoSaveMode = "append-v1" | "followup-lock" | "unsupported-mint" | "no-delta";

export interface AutoSaveLegPreview {
  direction: "in" | "out";
  symbol: string;
  mint?: string;
  decimals: number;
  deltaAbsUi: number;
  bps: number;
  lockUi: number;
  userSaveUi: number;
  rake331nUi: number;
}

export interface AutoSavePreview {
  enabled: boolean;
  mode: AutoSaveMode;
  legsMask: number;
  inBps: number;
  outBps: number;
  inLeg: AutoSaveLegPreview | null;
  outLeg: AutoSaveLegPreview | null;
  lockWireBase64?: string;
  note?: string;
}

export interface ApprovalRequest {
  connection?: boolean;
  expectedAccount?: string;
  returnForCosign?: true;
  id: string;
  origin: string;
  kind: "signTransaction" | "signAndSendTransaction" | "signAllTransactions" | "signMessage" | "inAppPreview";
  version: TxWireVersion;
  wireBase64?: string;
  wireBytes: number;
  maxWireBytes: number;
  signerCount: number;
  originalFeePayer?: string;
  existingSigCount: number;
  messageText?: string;
  activeRoleLabel?: string;
  simulation: SimulationPreview | null;
  autoSave?: AutoSavePreview | null;
  mintInit?: {
    isMintInit: boolean;
    mints: string[];
    programs: string[];
    suggestedLabel: string | null;
    reason: string | null;
  } | null;
  createdAt: number;
  onLabel?: string;
}

export type XnftCategory = "swap-lock" | "lst" | "games" | "trading" | "rpc" | "tools";

export interface XnftEntry {
  id: string;
  name: string;
  shortName: string;
  origin: string;
  iconText: string;
  accentColor: string;
  category: XnftCategory;
  embeddable: boolean;
  embedNote?: string;
  chain: "solana" | "evm" | "multi";
  verifiedPrograms: boolean;
  programIds: string[];
  programLabels: string[];
  destinationAllowlist?: string[];
  solRecurringCapLamports: string;
  solRecurringCapUi: string;
  sessionDurationLabel: string;
  author: string;
  description: string;
  status: "prod" | "wip";
}

export interface SwapLockQuotePreview {
  inputMint: string;
  outputMint: string;
  amountUi: string;
  inBps: number;
  outBps: number;
  expectedOutUi: string;
  usdLocked: number;
  holosolRidealongLamports: number;
  tierId: string;
  v1Bytes: number;
  wireBase64: string;
  whirlpool: string;
}
