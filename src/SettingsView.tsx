import { useState, useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Sliders,
  Plug,
  Sparkles,
  Info,
  Copy,
  Check,
  Send,
} from "lucide-react";
import {
  AnimationMode,
  HARNESS_ITEMS,
  readStoredBool,
  readStoredAnimationMode,
} from "./types";

type SettingsSection = "general" | "integrations" | "motion" | "about";

const NAV_ITEMS: { id: SettingsSection; label: string; icon: typeof Sliders }[] = [
  { id: "general", label: "General", icon: Sliders },
  { id: "integrations", label: "Integrations", icon: Plug },
  { id: "motion", label: "Motion", icon: Sparkles },
  { id: "about", label: "About", icon: Info },
];

const ANIMATION_OPTIONS: {
  id: AnimationMode;
  label: string;
  badge?: string;
  desc: string;
}[] = [
  {
    id: "subtle",
    label: "Subtle",
    badge: "Default",
    desc: "Fast scale and fade anchored to the top trigger (260ms).",
  },
  {
    id: "liquid",
    label: "Liquid / Genie",
    badge: "Experimental",
    desc: "Teardrop unfold outward from the anchor point with subtle settle (340ms).",
  },
  {
    id: "none",
    label: "None",
    desc: "Instant state changes with animation logic bypassed.",
  },
];

export function SettingsView() {
  const [section, setSection] = useState<SettingsSection>("general");
  const [listenerOn, setListenerOn] = useState(() =>
    readStoredBool("devhud.listenerOn", true)
  );
  const [voiceOn, setVoiceOn] = useState(() =>
    readStoredBool("devhud.voiceOn", false)
  );
  const [quietOn, setQuietOn] = useState(() =>
    readStoredBool("devhud.quietOn", true)
  );
  const [animMode, setAnimMode] = useState<AnimationMode>(
    readStoredAnimationMode
  );
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [hookStatus, setHookStatus] = useState<
    "idle" | "connecting" | "connected" | "error"
  >("idle");
  const [hookError, setHookError] = useState<string | null>(null);
  const [testPing, setTestPing] = useState<
    "idle" | "sending" | "sent" | "error"
  >("idle");

  useEffect(() => {
    invoke("set_bridge_enabled", { enabled: listenerOn }).catch(() => {});
  }, [listenerOn]);

  useEffect(() => {
    invoke("set_voice_enabled", { enabled: voiceOn }).catch(() => {});
  }, [voiceOn]);

  useEffect(() => {
    invoke<boolean>("check_claude_hook_status")
      .then((installed) => {
        if (installed) {
          setHookStatus((curr) => (curr === "idle" ? "connected" : curr));
        }
      })
      .catch(() => {});
  }, []);

  const updateToggle = (
    key: string,
    setter: (v: boolean) => void,
    value: boolean
  ) => {
    setter(value);
    try {
      localStorage.setItem(key, String(value));
    } catch {
      // ignore storage errors
    }
  };

  const selectAnimMode = (mode: AnimationMode) => {
    setAnimMode(mode);
    try {
      localStorage.setItem("devhud.animationMode", mode);
    } catch {
      // ignore storage errors
    }
  };

  const copySnippet = async (id: string, text: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1800);
  };

  const connectClaude = async () => {
    setHookStatus("connecting");
    setHookError(null);
    try {
      await invoke("install_claude_hook");
      setHookStatus("connected");
    } catch (err) {
      setHookStatus("error");
      setHookError(
        err instanceof Error ? err.message : String(err || "Install failed")
      );
    }
  };

  const sendTestAlert = async () => {
    setTestPing("sending");
    try {
      await invoke("send_test_alert");
      setTestPing("sent");
      setTimeout(() => setTestPing("idle"), 1800);
    } catch {
      setTestPing("error");
      setTimeout(() => setTestPing("idle"), 2000);
    }
  };

  return (
    <div className="ln-settings">
      <aside className="ln-sidebar" aria-label="Settings navigation">
        <nav className="ln-nav">
          {NAV_ITEMS.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              className={`ln-nav-item ${section === id ? "is-active" : ""}`}
              onClick={() => setSection(id)}
            >
              <Icon size={14} strokeWidth={1.75} />
              <span>{label}</span>
            </button>
          ))}
        </nav>
      </aside>

      <main className="ln-content">
        {section === "general" && (
          <section className="ln-section">
            <header className="ln-section-head">
              <h2>General</h2>
              <p>Local listener, input hotkeys, and visibility behavior.</p>
            </header>

            <div className="ln-list">
              <label className="ln-row">
                <div className="ln-row-text">
                  <span className="ln-row-title">Local Harness Bridge</span>
                  <span className="ln-row-desc">
                    Accept events on 127.0.0.1:4789/event
                  </span>
                </div>
                <span className="ln-switch">
                  <input
                    type="checkbox"
                    checked={listenerOn}
                    onChange={(e) =>
                      updateToggle(
                        "devhud.listenerOn",
                        setListenerOn,
                        e.target.checked
                      )
                    }
                  />
                  <span className="ln-switch-track" />
                </span>
              </label>

              <label className="ln-row">
                <div className="ln-row-text">
                  <span className="ln-row-title">Push-to-Talk Voice</span>
                  <span className="ln-row-desc">
                    Enable Alt+V speech input in the quick-reply bar
                  </span>
                </div>
                <span className="ln-switch">
                  <input
                    type="checkbox"
                    checked={voiceOn}
                    onChange={(e) =>
                      updateToggle(
                        "devhud.voiceOn",
                        setVoiceOn,
                        e.target.checked
                      )
                    }
                  />
                  <span className="ln-switch-track" />
                </span>
              </label>

              <label className="ln-row">
                <div className="ln-row-text">
                  <span className="ln-row-title">Quiet Mode</span>
                  <span className="ln-row-desc">
                    Hide HUD trigger when no alerts are active
                  </span>
                </div>
                <span className="ln-switch">
                  <input
                    type="checkbox"
                    checked={quietOn}
                    onChange={(e) =>
                      updateToggle(
                        "devhud.quietOn",
                        setQuietOn,
                        e.target.checked
                      )
                    }
                  />
                  <span className="ln-switch-track" />
                </span>
              </label>
            </div>
          </section>
        )}

        {section === "integrations" && (
          <section className="ln-section">
            <header className="ln-section-head ln-head-split">
              <div>
                <h2>Integrations</h2>
                <p>Connect coding agents to the local bridge.</p>
              </div>
              <button
                type="button"
                className={`ln-btn ${
                  testPing === "sent"
                    ? "is-success"
                    : testPing === "error"
                    ? "is-danger"
                    : ""
                }`}
                onClick={sendTestAlert}
                disabled={testPing === "sending"}
              >
                <Send size={12} />
                <span>
                  {testPing === "sent"
                    ? "Sent"
                    : testPing === "sending"
                    ? "Sending..."
                    : testPing === "error"
                    ? "Failed"
                    : "Test Alert"}
                </span>
              </button>
            </header>

            <div className="ln-list">
              <div className="ln-row">
                <div className="ln-row-text">
                  <span className="ln-row-title">Claude Code</span>
                  <span className="ln-row-desc">
                    Install Stop, Notification, and PermissionRequest hooks
                  </span>
                </div>
                <button
                  type="button"
                  className={`ln-btn ln-btn-primary ${
                    hookStatus === "connected"
                      ? "is-success"
                      : hookStatus === "error"
                      ? "is-danger"
                      : ""
                  }`}
                  onClick={connectClaude}
                  disabled={hookStatus === "connecting"}
                >
                  {hookStatus === "connected"
                    ? "Connected"
                    : hookStatus === "connecting"
                    ? "Connecting..."
                    : hookStatus === "error"
                    ? "Retry"
                    : "Connect"}
                </button>
              </div>

              {HARNESS_ITEMS.map((item) => (
                <div key={item.id} className="ln-row">
                  <div className="ln-row-text">
                    <span className="ln-row-title">{item.name}</span>
                    <span className="ln-row-desc">{item.subtitle}</span>
                  </div>
                  <button
                    type="button"
                    className={`ln-btn ${
                      copiedId === item.id ? "is-success" : ""
                    }`}
                    onClick={() => copySnippet(item.id, item.snippet)}
                  >
                    {copiedId === item.id ? (
                      <Check size={12} />
                    ) : (
                      <Copy size={12} />
                    )}
                    <span>{copiedId === item.id ? "Copied" : "Copy"}</span>
                  </button>
                </div>
              ))}
            </div>

            {hookStatus === "error" && hookError && (
              <p className="ln-error">{hookError}</p>
            )}
          </section>
        )}

        {section === "motion" && (
          <section className="ln-section">
            <header className="ln-section-head">
              <h2>Motion</h2>
              <p>
                Choose how the HUD expands and contracts from its top anchor.
              </p>
            </header>

            <div className="ln-list">
              {ANIMATION_OPTIONS.map((opt) => {
                const selected = animMode === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    className={`ln-row ln-radio-row ${
                      selected ? "is-selected" : ""
                    }`}
                    onClick={() => selectAnimMode(opt.id)}
                  >
                    <div className="ln-row-text">
                      <span className="ln-row-title">
                        {opt.label}
                        {opt.badge && (
                          <span className="ln-badge">{opt.badge}</span>
                        )}
                      </span>
                      <span className="ln-row-desc">{opt.desc}</span>
                    </div>
                    <span
                      className={`ln-radio ${selected ? "is-checked" : ""}`}
                      aria-hidden="true"
                    />
                  </button>
                );
              })}
            </div>
          </section>
        )}

        {section === "about" && (
          <section className="ln-section">
            <header className="ln-section-head">
              <h2>About</h2>
              <p>Runtime configuration and global shortcuts.</p>
            </header>

            <div className="ln-list">
              <div className="ln-row">
                <span className="ln-row-title">Version</span>
                <span className="ln-mono">0.1.0</span>
              </div>
              <div className="ln-row">
                <span className="ln-row-title">Bridge Endpoint</span>
                <span className="ln-mono">127.0.0.1:4789</span>
              </div>
              <div className="ln-row">
                <span className="ln-row-title">Quick Reply</span>
                <kbd className="ln-kbd">Alt + G</kbd>
              </div>
              <div className="ln-row">
                <span className="ln-row-title">Voice Reply</span>
                <kbd className="ln-kbd">Alt + V</kbd>
              </div>
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
