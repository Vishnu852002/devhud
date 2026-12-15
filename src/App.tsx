import { useState } from "react";
import { AlertCircle, GitPullRequest, Bot, X, RotateCw, ChevronDown, ChevronUp } from "lucide-react";
import "./App.css";

type AlertKind = "ci" | "pr" | "agent";

interface HudAlert {
  id: string;
  kind: AlertKind;
  repo: string;
  summary: string;
  age: string;
}

const INITIAL_ALERTS: HudAlert[] = [
  {
    id: "1",
    kind: "ci",
    repo: "Vishnu852002/maindomain",
    summary: "Tests failed: auth.test.ts:42",
    age: "1m",
  },
  {
    id: "2",
    kind: "pr",
    repo: "Vishnu852002/devhud",
    summary: "PR #12: Review requested",
    age: "4m",
  },
  {
    id: "3",
    kind: "agent",
    repo: "Dev (OpenBot)",
    summary: "Waiting: approve deploy",
    age: "now",
  },
];

function AlertIcon({ kind }: { kind: AlertKind }) {
  if (kind === "ci") return <AlertCircle size={14} className="icon-ci" />;
  if (kind === "pr") return <GitPullRequest size={14} className="icon-pr" />;
  return <Bot size={14} className="icon-agent" />;
}

function App() {
  const [alerts, setAlerts] = useState<HudAlert[]>(INITIAL_ALERTS);
  const [expanded, setExpanded] = useState(false);

  const dismiss = (id: string) => {
    setAlerts((prev) => prev.filter((a) => a.id !== id));
  };

  const resetDemo = () => {
    setAlerts(INITIAL_ALERTS);
    setExpanded(true);
  };

  const hasAlerts = alerts.length > 0;

  return (
    <div className="island-root" data-tauri-drag-region>
      <div
        className={`island-notch ${expanded ? "is-expanded" : ""} ${hasAlerts ? "has-alerts" : ""}`}
        onClick={() => setExpanded((e) => !e)}
        title={expanded ? "Collapse HUD" : "Expand alerts"}
      >
        <span className={`status-dot ${hasAlerts ? "dot-alert" : "dot-ok"}`} />
        <span className="island-label">
          {hasAlerts ? `${alerts.length} alert${alerts.length > 1 ? "s" : ""}` : "devhud"}
        </span>
        {expanded ? <ChevronUp size={12} className="chev" /> : <ChevronDown size={12} className="chev" />}
      </div>

      {expanded && (
        <div className="island-drawer">
          {hasAlerts ? (
            alerts.map((alert) => (
              <div key={alert.id} className={`hud-pill kind-${alert.kind}`}>
                <AlertIcon kind={alert.kind} />
                <div className="pill-body">
                  <div className="pill-top">
                    <span className="pill-repo">{alert.repo}</span>
                    <span className="pill-age">{alert.age}</span>
                  </div>
                  <div className="pill-summary">{alert.summary}</div>
                </div>
                <button
                  className="pill-dismiss"
                  onClick={() => dismiss(alert.id)}
                  title="Dismiss"
                >
                  <X size={12} />
                </button>
              </div>
            ))
          ) : (
            <div className="empty-pill">
              <span>All clear</span>
              <button className="ctrl-btn" onClick={resetDemo} title="Reset demo alerts">
                <RotateCw size={12} />
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default App;
