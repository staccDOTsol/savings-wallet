import { fmtSol } from "../constants.ts";

export interface AppScopeItem {
  appId: string;
  label: string;
  origin: string;
  dailySolCapLamports: number;
  sessionHours: number;
  programs: string[];
  available?: boolean;
  unavailablePrograms?: string[];
  note?: string;
}

interface ConnectedAppsCardProps {
  apps: AppScopeItem[];
  swigDeployed: boolean;
  watchOnly: boolean;
  busyAppId?: string | null;
  grantedAppIds?: string[];
  onGrantApp: (appId: string) => void;
  onRevokeApp?: (appId: string) => void;
}

export function ConnectedAppsCard({
  apps,
  swigDeployed,
  watchOnly,
  busyAppId = null,
  grantedAppIds = [],
  onGrantApp,
  onRevokeApp,
}: ConnectedAppsCardProps) {
  return (
    <section className="sw-card" aria-label="Connected portfolio apps">
      <div className="sw-card-head">
        <div style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
          <h2 className="sw-card-title">Connected Apps</h2>
          <span className="sw-badge tnum">{apps.length}</span>
        </div>
        <span className="sw-badge sw-badge--accent">Scoped Sessions</span>
      </div>

      <div className="sw-list">
        {apps.map((app) => {
          const granted = grantedAppIds.includes(app.appId);
          return (
            <div
              key={app.appId}
              className={`sw-row ${granted ? "sw-row--highlight" : ""}`}
            >
              <div className="sw-row-left">
                <div className="sw-row-meta">
                  <span className="sw-row-title">
                    <span>{app.label}</span>
                    {granted && (
                      <span className="sw-badge sw-badge--accent" style={{ padding: "1px 5px", fontSize: 9.5 }}>
                        Active
                      </span>
                    )}
                  </span>
                  {app.unavailablePrograms?.length ? (
                    <small style={{ color:"#a9aaae", fontSize:10 }}>{app.unavailablePrograms.join(" · ")} · coming back again soon</small>
                  ) : null}
                  <span className="sw-row-sub mono">
                    {fmtSol(app.dailySolCapLamports / 1e9, 2)} SOL/{app.sessionHours >= 48 ? `${Math.round(app.sessionHours / 24)}d` : `${app.sessionHours}h`}
                    {app.programs.length > 0 ? ` · ${app.programs.length} progs` : " · read/x402"}
                  </span>
                </div>
              </div>

              {granted && onRevokeApp ? (
                <button
                  type="button"
                  className="sw-btn sw-btn--danger sw-btn--xs"
                  disabled={watchOnly || busyAppId === app.appId}
                  onClick={() => onRevokeApp(app.appId)}
                >
                  Revoke
                </button>
              ) : (
                <button
                  type="button"
                  className="sw-btn sw-btn--sm"
                  style={{ height: 28, fontSize: 11, padding: "0 9px", filter: app.available === false ? "grayscale(1)" : undefined }}
                  disabled={app.available === false || watchOnly || !swigDeployed || busyAppId === app.appId}
                  onClick={() => onGrantApp(app.appId)}
                >
                  {busyAppId === app.appId ? "…" : "Grant"}
                </button>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
