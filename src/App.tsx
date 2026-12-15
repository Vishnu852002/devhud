import { useState } from "react";
import { AlertCircle, GitPullRequest, Bot, X, RotateCw, EyeOff, Eye } from "lucide-react";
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
  const [quietMode, setQuietMode] = useState(false);

  const dismiss = (id: string) => {
    setAlerts((prev) => prev.filter((a) => a.id !== id));
  };

  const resetDemo = () => {
    setAlerts(INITIAL_ALERTS);
    setQuietMode(false);
  };

  return (
    <div className="hud-root" data-tauri-drag-region>
      <div className="hud-header" data-tauri-drag-region>
        <span className="hud-brand" data-tauri-drag-region>
          <span className="dot" /> devhud
        </span>
        <div className="hud-controls">
          <button
            className="ctrl-btn"
            onClick={() => setQuietMode((q) => !q)}
            title={quietMode ? "Show alerts" : "Quiet mode"}
          >
            {quietMode ? <Eye size={12} /> : <EyeOff size={12} />}
          </button>
          {alerts.length === 0 && (
            <button className="ctrl-btn" onClick={resetDemo} title="Reset demo alerts">
              <RotateCw size={12} />
            </button>
          )}
        </div>
      </div>

      {!quietMode && alerts.length > 0 && (
        <div className="pill-stack">
          {alerts.map((alert) => (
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
          ))}
        </div>
      )}
    </div>
  );
}

export default App;
