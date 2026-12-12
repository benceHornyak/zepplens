import type { NetworkExposureContract } from "@zepplens/contracts";
import { getApiToken, setApiToken } from "../api";

export function Settings({
  network,
  theme,
  hasToken,
  onClearToken,
}: {
  network: NetworkExposureContract | undefined;
  theme: string;
  hasToken?: boolean;
  onClearToken?: (() => void) | undefined;
}) {
  const tokenActive = hasToken ?? getApiToken() !== null;
  const handleClearToken = () => {
    if (onClearToken) onClearToken();
    else setApiToken(null);
  };

  return (
    <div className="page-stack">
      <section className="page-title">
        <span className="kicker">Local by default</span>
        <h1>Settings</h1>
        <p>Health data and snapshots remain in your platform application-data directory.</p>
      </section>
      <section className="panel settings-list">
        <div>
          <span>Appearance</span>
          <strong>{theme === "light" ? "Warm light" : "Graphite dark"}</strong>
        </div>
        <div>
          <span>Network</span>
          <strong>
            {network?.exposure === "loopback"
              ? "Loopback only"
              : network?.exposure === "lan"
                ? tokenActive
                  ? "Local network, bearer token active"
                  : "Local network, without authentication"
                : "Unknown"}
          </strong>
        </div>
        {tokenActive && (
          <div>
            <span>API bearer token</span>
            <div className="settings-actions">
              <strong>Active in memory</strong>
              <button className="text-button" onClick={handleClearToken} type="button">
                Clear token
              </button>
            </div>
          </div>
        )}
        <div>
          <span>Telemetry</span>
          <strong>None</strong>
        </div>
        <div>
          <span>Database encryption</span>
          <strong>Use OS disk encryption</strong>
        </div>
      </section>
    </div>
  );
}
