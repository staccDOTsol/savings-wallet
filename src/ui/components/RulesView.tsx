import {
  SQUADS_SMART_ACCOUNT_PROGRAM_ID,
  SWIG_PROGRAM_ID,
  fmtSol,
  labelProgram,
  shortAddr,
  solscanAccount,
} from "../constants.ts";
import type {
  EnginesConfig,
  RulePresetId,
  SquadsAccountState,
  SwigAccountState,
} from "../types.ts";
import { ExternalGlyph, ShieldGlyph } from "./Icons.tsx";

interface RulesViewProps {
  engines: EnginesConfig;
  rulePresetsEnabled: boolean;
  swigState: SwigAccountState;
  squadsState: SquadsAccountState;
  watchOnly: boolean;
  busyPreset?: RulePresetId | "create" | number | null;
  error?: string | null;
  onCreateSwig: () => void;
  onAddPreset: (preset: RulePresetId) => void;
  onRevokeRole: (roleId: number) => void;
  onInspectSquadsAddr?: (addr: string) => void;
}

const RULE_PRESETS: Array<{ id: RulePresetId; title: string; sub: string }> = [
  { id: "daily_sol", title: "0.1 SOL / 24h", sub: "Recurring spend cap" },
  { id: "swap_lock_only", title: "Swap & Lock Only", sub: "ETZVHjJs · Orca · JUP" },
  { id: "session_24h", title: "24h Session Key", sub: "Temp Ed25519 key" },
];

export function RulesView({
  engines,
  rulePresetsEnabled,
  swigState,
  squadsState,
  watchOnly,
  busyPreset = null,
  error = null,
  onCreateSwig,
  onAddPreset,
  onRevokeRole,
}: RulesViewProps) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {engines.swig && (
        <section className="sw-card" aria-label="Swig on-chain policy rules">
          <div className="sw-card-head">
            <div style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
              <h2 className="sw-card-title">Swig Rules</h2>
              <span className="sw-badge sw-badge--accent mono">{shortAddr(SWIG_PROGRAM_ID, 6, 3)}</span>
            </div>
            <a
              href={solscanAccount(swigState.pda)}
              target="_blank"
              rel="noreferrer"
              className="sw-addr-pill mono"
              title={swigState.pda}
            >
              <span>{shortAddr(swigState.pda, 4, 4)}</span>
              <ExternalGlyph size={10} />
            </a>
          </div>

          {error && <div className="sw-alert sw-alert--danger">{error}</div>}

          {!swigState.deployed ? (
            <div className="sw-well">
              <div style={{ fontSize: 13, fontWeight: 700, color: "var(--text)" }}>
                Smart account not deployed
              </div>
              <div className="sw-row-sub" style={{ whiteSpace: "normal" }}>
                Deploy Swig PDA for spend caps, allowlists &amp; passkeys.
              </div>
              <div className="sw-kv" style={{ marginTop: 4 }}>
                <span className="sw-kv-k">Est. rent</span>
                <span className="sw-kv-v mono tnum">
                  ~{fmtSol(swigState.rentEstimateLamports / 1e9, 4)} SOL
                </span>
              </div>
              <button
                type="button"
                className="sw-btn sw-btn--primary sw-btn--full"
                style={{ marginTop: 4 }}
                disabled={watchOnly || busyPreset === "create"}
                onClick={onCreateSwig}
              >
                <ShieldGlyph size={14} />
                <span>
                  {busyPreset === "create"
                    ? "Building tx…"
                    : "Create Swig Smart Account"}
                </span>
              </button>
            </div>
          ) : (
            <div className="sw-list">
              {swigState.roles.map((role) => (
                <div key={role.roleId} className="sw-role-card">
                  <div className="sw-role-top">
                    <div style={{ display: "inline-flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                      <span className="sw-badge sw-badge--accent">Role #{role.roleId}</span>
                      <span className="sw-badge">{role.authorityType}</span>
                      {role.isRoot && <span className="sw-badge sw-badge--solid">Root</span>}
                    </div>
                    {!role.isRoot && !watchOnly && (
                      <button
                        type="button"
                        className="sw-btn sw-btn--danger sw-btn--xs"
                        disabled={busyPreset === role.roleId}
                        onClick={() => onRevokeRole(role.roleId)}
                      >
                        {busyPreset === role.roleId ? "…" : "Revoke"}
                      </button>
                    )}
                  </div>

                  <div className="sw-kv">
                    <span className="sw-kv-k">Authority</span>
                    <span className="sw-kv-v mono">{shortAddr(role.authorityPubkey, 6, 4)}</span>
                  </div>

                  {role.solLimitMaxLamports && (
                    <div className="sw-kv">
                      <span className="sw-kv-k">Remaining cap</span>
                      <span className="sw-kv-v sw-kv-v--accent mono tnum">
                        {fmtSol(Number(role.solLimitRemainingLamports ?? "0") / 1e9, 4)} /{" "}
                        {fmtSol(Number(role.solLimitMaxLamports) / 1e9, 4)} SOL
                      </span>
                    </div>
                  )}

                  {role.expirySlot !== null && (
                    <div className="sw-kv">
                      <span className="sw-kv-k">Expiry slot</span>
                      <span className="sw-kv-v mono tnum">{role.expirySlot.toLocaleString()}</span>
                    </div>
                  )}

                  {(role.allowedPrograms.length > 0 || role.actionsSummary.length > 0) && (
                    <div className="sw-chip-row">
                      {role.allowedPrograms.map((pid) => (
                        <span key={pid} className="sw-chip sw-chip--accent">
                          {labelProgram(pid)}
                        </span>
                      ))}
                      {role.actionsSummary.map((act) => (
                        <span key={act} className="sw-chip">
                          {act}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {rulePresetsEnabled && (
            <div className="sw-field">
              <span className="sw-section-kicker">Add Rule — 1-Tap Presets</span>
              <div className="sw-preset-grid">
                {RULE_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    className={`sw-preset-btn ${busyPreset === preset.id ? "sw-preset-btn--active" : ""}`}
                    disabled={watchOnly || !swigState.deployed || busyPreset !== null}
                    onClick={() => onAddPreset(preset.id)}
                  >
                    <span className="sw-preset-title">{preset.title}</span>
                    <span className="sw-preset-sub">{preset.sub}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </section>
      )}

      {engines.squads && (
        <section className="sw-card" aria-label="Squads Smart Account inspector">
          <div className="sw-card-head">
            <div style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
              <h2 className="sw-card-title">Squads Inspector</h2>
              <span className="sw-badge">Read-only</span>
            </div>
            <span className="sw-badge mono">{shortAddr(SQUADS_SMART_ACCOUNT_PROGRAM_ID, 6, 3)}</span>
          </div>

          <div className="sw-well">
            <div className="sw-kv">
              <span className="sw-kv-k">Program</span>
              <span className="sw-kv-v mono">{shortAddr(SQUADS_SMART_ACCOUNT_PROGRAM_ID, 6, 4)}</span>
            </div>
            <div className="sw-kv">
              <span className="sw-kv-k">Account status</span>
              <span className="sw-kv-v">
                {squadsState.loading
                  ? "Checking…"
                  : squadsState.deployed
                    ? "Verified on-chain"
                    : "Not deployed"}
              </span>
            </div>
            {squadsState.deployed && (
              <div className="sw-kv">
                <span className="sw-kv-k">Balance</span>
                <span className="sw-kv-v mono tnum">
                  {fmtSol(squadsState.lamports / 1e9, 4)} SOL
                </span>
              </div>
            )}
          </div>

          <a
            href="https://docs.squads.so"
            target="_blank"
            rel="noreferrer"
            className="sw-btn sw-btn--sm sw-btn--full"
          >
            <span>Squads Smart Account Docs</span>
            <ExternalGlyph size={11} />
          </a>
        </section>
      )}
    </div>
  );
}
