import { useState, useEffect, useRef } from "react";
import { getCurrentWindow, LogicalSize } from "@tauri-apps/api/window";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { AlertCircle, GitPullRequest, Bot, X, RotateCw, ChevronDown, ChevronUp, Copy, Check, Mic, Radio, BellOff, Send } from "lucide-react";
import "./App.css";

type AlertKind = "ci" | "pr" | "agent";

interface HudAlert {
  id: string;
  kind: AlertKind;
  repo: string;
  summary: string;
  age: string;
  createdAt: number;
  actionable?: boolean;
}

const INITIAL_ALERTS: HudAlert[] = [
  {
    id: "1",
    kind: "ci",
    repo: "Vishnu852002/maindomain",
    summary: "Tests failed: auth.test.ts:42",
    age: "1m",
    createdAt: Date.now() - 60_000,
  },
  {
    id: "2",
    kind: "pr",
    repo: "Vishnu852002/devhud",
    summary: "PR #12: Review requested",
    age: "4m",
    createdAt: Date.now() - 240_000,
  },
  {
    id: "3",
    kind: "agent",
    repo: "Dev (OpenBot)",
    summary: "Waiting: approve deploy",
    age: "now",
    createdAt: Date.now(),
    actionable: true,
  },
];

function formatElapsed(ms: number): string {
  const secs = Math.max(0, Math.floor(ms / 1000));
  if (secs < 60) return `${secs}s`;
  return `${Math.floor(secs / 60)}m`;
}

function AlertIcon({ kind }: { kind: AlertKind }) {
  if (kind === "ci") return <AlertCircle size={14} className="icon-ci" />;
  if (kind === "pr") return <GitPullRequest size={14} className="icon-pr" />;
  return <Bot size={14} className="icon-agent" />;
}

const AGENT_SETUP_PROMPT = `Connect yourself to devhud (http://127.0.0.1:4789/event) so you can notify me while I'm gaming.
When you finish a task, hit an error, or need my approval, POST JSON:
{ "kind": "agent", "repo": "<project>", "summary": "<1-line status>" }
Keep summaries under 60 chars and only ping me when action is needed.`;

function readStoredBool(key: string, fallback: boolean): boolean {
  try {
    const val = localStorage.getItem(key);
    return val === null ? fallback : val === "true";
  } catch {
    return fallback;
  }
}

function SettingsView() {
  const [listenerOn, setListenerOn] = useState(() => readStoredBool("devhud.listenerOn", true));
  const [voiceOn, setVoiceOn] = useState(() => readStoredBool("devhud.voiceOn", false));
  const [quietOn, setQuietOn] = useState(() => readStoredBool("devhud.quietOn", true));
  const [copied, setCopied] = useState(false);
  const [hookStatus, setHookStatus] = useState<"idle" | "connecting" | "connected" | "error">("idle");
  const [hookError, setHookError] = useState<string | null>(null);
  const [testPing, setTestPing] = useState<"idle" | "sending" | "sent" | "error">("idle");

  useEffect(() => {
    invoke("set_bridge_enabled", { enabled: listenerOn }).catch(() => {});
  }, [listenerOn]);

  useEffect(() => {
    invoke<boolean>("check_claude_hook_status")
      .then((installed) => {
        if (installed) setHookStatus((current) => current === "idle" ? "connected" : current);
      })
      .catch(() => {});
  }, []);

  const updateToggle = (key: string, setter: (v: boolean) => void, value: boolean) => {
    setter(value);
    try {
      localStorage.setItem(key, String(value));
    } catch {
      // ignore storage errors
    }
  };

  const copyPrompt = async () => {
    await navigator.clipboard.writeText(AGENT_SETUP_PROMPT);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const connectClaude = async () => {
    setHookStatus("connecting");
    setHookError(null);
    try {
      await invoke("install_claude_hook");
      setHookStatus("connected");
    } catch (err) {
      setHookStatus("error");
      setHookError(err instanceof Error ? err.message : String(err || "Failed to install hook"));
    }
  };

  const sendTestAlert = async () => {
    setTestPing("sending");
    try {
      const res = await fetch("http://127.0.0.1:4789/event", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "agent",
          repo: "devhud",
          summary: "Test alert: approve action",
          actionable: true,
        }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setTestPing("sent");
      setTimeout(() => setTestPing("idle"), 1800);
    } catch {
      setTestPing("error");
      setTimeout(() => setTestPing("idle"), 2000);
    }
  };

  return (
    <div className="settings-root">
      <div className="settings-header">
        <span className="dot-ok status-dot" />
        <div>
          <h1>devhud</h1>
          <p>Lightweight developer HUD for gaming</p>
        </div>
      </div>

      <div className="settings-card">
        <label className="setting-row">
          <span className="setting-info">
            <Radio size={15} />
            <span>
              <strong>Local Harness Bridge</strong>
              <small>Listen on 127.0.0.1:4789/event</small>
            </span>
          </span>
          <input type="checkbox" checked={listenerOn} onChange={(e) => updateToggle("devhud.listenerOn", setListenerOn, e.target.checked)} />
        </label>

        <label className="setting-row">
          <span className="setting-info">
            <Mic size={15} />
            <span>
              <strong>Push-to-Talk Voice (Alt+V)</strong>
              <small>Speak to your active coding agent</small>
            </span>
          </span>
          <input type="checkbox" checked={voiceOn} onChange={(e) => updateToggle("devhud.voiceOn", setVoiceOn, e.target.checked)} />
        </label>

        <label className="setting-row">
          <span className="setting-info">
            <BellOff size={15} />
            <span>
              <strong>Quiet Mode</strong>
              <small>Hide notch when all checks are green</small>
            </span>
          </span>
          <input type="checkbox" checked={quietOn} onChange={(e) => updateToggle("devhud.quietOn", setQuietOn, e.target.checked)} />
        </label>
      </div>

      <div className="settings-card prompt-card">
        <div className="prompt-top">
          <strong>Auto-Connect Any Agent</strong>
          <div className="prompt-actions">
            <button
              className={`connect-btn ${hookStatus === "connected" ? "is-connected" : hookStatus === "error" ? "is-error" : ""}`}
              onClick={connectClaude}
              disabled={hookStatus === "connecting"}
            >
              {hookStatus === "connected"
                ? "Connected ✓"
                : hookStatus === "connecting"
                ? "Connecting..."
                : hookStatus === "error"
                ? "Retry Connect"
                : "1-Click Connect Claude Code"}
            </button>
            <button className="copy-btn" onClick={copyPrompt}>
              {copied ? <Check size={13} /> : <Copy size={13} />}
              {copied ? "Copied" : "Copy Setup Prompt"}
            </button>
            <button
              className={`connect-btn ${testPing === "sent" ? "is-connected" : testPing === "error" ? "is-error" : ""}`}
              onClick={sendTestAlert}
              disabled={testPing === "sending"}
            >
              {testPing === "sent"
                ? "Sent ✓"
                : testPing === "sending"
                ? "Sending..."
                : testPing === "error"
                ? "Ping Failed"
                : "Send Test Alert"}
            </button>
          </div>
        </div>
        {hookStatus === "error" && hookError && (
          <p className="hook-error">{hookError}</p>
        )}
        <p className="prompt-desc">
          Paste this into OpenBot, Claude Code, Codex, or OpenCode—the agent will wire itself up to devhud.
        </p>
      </div>
    </div>
  );
}

function App() {
  if (getCurrentWindow().label === "settings") {
    return <SettingsView />;
  }
  const [alerts, setAlerts] = useState<HudAlert[]>(INITIAL_ALERTS);
  const [expanded, setExpanded] = useState(false);
  const [replyOpen, setReplyOpen] = useState(false);
  const [replyText, setReplyText] = useState("");
  const [listening, setListening] = useState(false);
  const [quietOn, setQuietOn] = useState(() => readStoredBool("devhud.quietOn", true));
  const [now, setNow] = useState(Date.now());
  const [toast, setToast] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = (label: string) => {
    setToast(label);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 1500);
  };

  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === "devhud.quietOn") {
        setQuietOn(e.newValue === null ? true : e.newValue === "true");
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  useEffect(() => {
    invoke("set_tray_tooltip", { count: alerts.length }).catch(() => {});
  }, [alerts.length]);

  useEffect(() => {
    invoke("set_auto_hide_paused", { paused: expanded || replyOpen }).catch(() => {});
  }, [expanded, replyOpen]);

  useEffect(() => {
    const win = getCurrentWindow();
    if (quietOn && alerts.length === 0 && !replyOpen && !expanded) {
      win.hide().catch(() => {});
    } else {
      win.show().catch(() => {});
    }
  }, [quietOn, alerts.length, replyOpen, expanded]);

  useEffect(() => {
    const syncSize = () => {
      if (!expanded && !replyOpen) {
        getCurrentWindow().setSize(new LogicalSize(300, 44)).catch(() => {});
        return;
      }
      const measured = rootRef.current?.scrollHeight ?? (expanded ? 200 : 84);
      const height = Math.min(320, Math.max(expanded ? 120 : 84, Math.ceil(measured)));
      getCurrentWindow().setSize(new LogicalSize(300, height)).catch(() => {});
    };

    const raf = requestAnimationFrame(syncSize);
    const el = rootRef.current;
    if (!el || typeof ResizeObserver === "undefined") {
      return () => cancelAnimationFrame(raf);
    }
    const observer = new ResizeObserver(() => syncSize());
    observer.observe(el);
    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
    };
  }, [expanded, replyOpen, alerts]);

  useEffect(() => {
    if (alerts.length === 0) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [alerts.length]);

  useEffect(() => {
    const openQuickReply = () => {
      setReplyOpen(true);
      setListening(false);
      setTimeout(() => inputRef.current?.focus(), 30);
    };
    const toggleVoiceReply = () => {
      setReplyOpen(true);
      setListening((prev) => !prev);
      setTimeout(() => inputRef.current?.focus(), 30);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.altKey && (e.key === "g" || e.key === "G")) {
        e.preventDefault();
        openQuickReply();
      } else if (e.altKey && (e.key === "v" || e.key === "V")) {
        e.preventDefault();
        toggleVoiceReply();
      } else if (e.key === "Escape" && replyOpen) {
        setReplyOpen(false);
        setListening(false);
      } else if (e.key === "Escape" && expanded) {
        setExpanded(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);

    const unlistenQuick = listen("hotkey-quick-reply", openQuickReply);
    const unlistenVoice = listen("hotkey-voice-reply", toggleVoiceReply);

    return () => {
      window.removeEventListener("keydown", onKeyDown);
      unlistenQuick.then((fn) => fn()).catch(() => {});
      unlistenVoice.then((fn) => fn()).catch(() => {});
    };
  }, [replyOpen, expanded]);

  useEffect(() => {
    if (!listening) return;
    type SpeechRecognitionCtor = new () => {
      continuous: boolean;
      interimResults: boolean;
      lang: string;
      onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
      onerror: (() => void) | null;
      onend: (() => void) | null;
      start: () => void;
      stop: () => void;
    };
    const win = window as unknown as {
      SpeechRecognition?: SpeechRecognitionCtor;
      webkitSpeechRecognition?: SpeechRecognitionCtor;
    };
    const Recognition = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (!Recognition) {
      setListening(false);
      return;
    }

    const recognition = new Recognition();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = "en-US";
    recognition.onresult = (event) => {
      const transcript = Array.from(event.results)
        .map((res) => res[0]?.transcript ?? "")
        .join("")
        .trim();
      if (transcript) {
        setReplyText(transcript);
      }
    };
    recognition.onerror = () => setListening(false);
    recognition.onend = () => setListening(false);

    try {
      recognition.start();
    } catch {
      setListening(false);
    }

    return () => {
      try {
        recognition.stop();
      } catch {
        // ignore stop errors
      }
    };
  }, [listening]);

  useEffect(() => {
    const unlisten = listen<string>("hud-alert", (event) => {
      try {
        const data = JSON.parse(event.payload);
        const next: HudAlert = {
          id: crypto.randomUUID(),
          kind: data.kind === "ci" || data.kind === "pr" ? data.kind : "agent",
          repo: String(data.repo || "agent"),
          summary: String(data.summary || "Update"),
          age: "now",
          createdAt: Date.now(),
          actionable: Boolean(data.actionable),
        };
        setAlerts((prev) => [next, ...prev].slice(0, 8));
        setExpanded(true);
      } catch {
        // ignore malformed payload
      }
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);

  const dismiss = (id: string) => {
    setAlerts((prev) => prev.filter((a) => a.id !== id));
  };

  const handleDecision = (alert: HudAlert, decision: "approve" | "deny") => {
    invoke("send_hud_reply", {
      payload: JSON.stringify({ type: "decision", decision, id: alert.id, repo: alert.repo }),
    }).catch(() => {});
    showToast(decision === "approve" ? "Approved ✓" : "Denied ✕");
    dismiss(alert.id);
  };

  const submitReply = (e: React.FormEvent) => {
    e.preventDefault();
    const text = replyText.trim();
    if (!text) return;
    invoke("send_hud_reply", {
      payload: JSON.stringify({ type: "message", text }),
    }).catch(() => {});
    showToast("Sent ✓");
    setReplyText("");
    setReplyOpen(false);
    setListening(false);
  };

  const resetDemo = () => {
    setAlerts(INITIAL_ALERTS);
    setExpanded(true);
  };

  const hasAlerts = alerts.length > 0;
  const latestElapsed = hasAlerts ? formatElapsed(now - alerts[0].createdAt) : "";

  return (
    <div ref={rootRef} className="island-root" data-tauri-drag-region>
      <div
        className={`island-notch ${expanded ? "is-expanded" : ""} ${hasAlerts ? "has-alerts" : ""}`}
        onClick={() => setExpanded((e) => !e)}
        title={expanded ? "Collapse HUD" : "Expand alerts"}
      >
        <span className={`status-dot ${hasAlerts ? "dot-alert" : "dot-ok"}`} />
        <span className={`island-label ${toast ? "is-toast" : ""}`}>
          {toast ?? (hasAlerts ? `${alerts.length} alert${alerts.length > 1 ? "s" : ""}` : "devhud")}
        </span>
        {hasAlerts && <span className="notch-timer">{latestElapsed}</span>}
        {expanded ? <ChevronUp size={12} className="chev" /> : <ChevronDown size={12} className="chev" />}
        {hasAlerts && <span className="notch-progress" />}
      </div>

      {replyOpen && (
        <form className="quick-reply-bar" onSubmit={submitReply}>
          <button
            type="button"
            className={`mic-btn ${listening ? "is-listening" : ""}`}
            onClick={() => setListening((l) => !l)}
            title="Toggle voice (Alt+V)"
          >
            <Mic size={12} />
          </button>
          <input
            ref={inputRef}
            className="quick-reply-input"
            value={replyText}
            onChange={(e) => setReplyText(e.target.value)}
            placeholder={listening ? "Listening..." : "Reply to active agent..."}
          />
          <button type="submit" className="send-btn" title="Send">
            <Send size={12} />
          </button>
        </form>
      )}

      {expanded && (
        <div className="island-drawer">
          {hasAlerts ? (
            <>
              {alerts.map((alert) => (
                <div key={alert.id} className={`hud-pill kind-${alert.kind}`}>
                  <AlertIcon kind={alert.kind} />
                  <div className="pill-body">
                    <div className="pill-top">
                      <span className="pill-repo">{alert.repo}</span>
                      <span className="pill-age">{alert.age}</span>
                    </div>
                    <div className="pill-summary">{alert.summary}</div>
                    {alert.actionable && (
                      <div className="pill-actions">
                        <button className="act-btn act-approve" onClick={() => handleDecision(alert, "approve")}>
                          Approve
                        </button>
                        <button className="act-btn act-deny" onClick={() => handleDecision(alert, "deny")}>
                          Deny
                        </button>
                      </div>
                    )}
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
              {alerts.length > 1 && (
                <div className="drawer-footer">
                  <button className="clear-all-btn" onClick={() => setAlerts([])}>
                    Clear all
                  </button>
                </div>
              )}
            </>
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
