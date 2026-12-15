import { useState, useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Copy, Check, ChevronRight, ChevronDown } from "lucide-react";
import {
  AnimationMode,
  HARNESS_ITEMS,
  readStoredBool,
  readStoredAnimationMode,
} from "./types";

type SettingsTab = "general" | "integrations";

const ANIMATION_OPTIONS: {
  id: AnimationMode;
  label: string;
  hint: string;
}[] = [
  {
    id: "liquid",
    label: "Genie",
    hint: "Funnels from the top pill using WebGL mesh deformation.",
  },
  {
    id: "subtle",
    label: "Subtle",
    hint: "Quick opacity and top-anchored scale transition.",
  },
  {
    id: "none",
    label: "None",
    hint: "Instant open and close with no motion.",
  },
];

function ToggleSwitch({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
}) {
  return (
    <label className="sw" aria-label={label}>
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className="sw-track">
        <span className="sw-thumb" />
      </span>
    </label>
  );
}

export function SettingsView() {
  const [tab, setTab] = useState<SettingsTab>("general");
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
  const [expandedHarness, setExpandedHarness] = useState<string | null>(null);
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
      setTimeout(() => setTestPing("idle"), 1600);
    } catch {
      setTestPing("error");
      setTimeout(() => setTestPing("idle"), 1800);
    }
  };

  const activeAnimOption =
    ANIMATION_OPTIONS.find((opt) => opt.id === animMode) ??
    ANIMATION_OPTIONS[0];

  return (
    <div className="st-shell">
      <header className="st-header">
        <nav className="st-tabs" aria-label="Settings sections">
          <button
            type="button"
            className={`st-tab ${tab === "general" ? "is-active" : ""}`}
            onClick={() => setTab("general")}
          >
            General
          </button>
          <button
            type="button"
            className={`st-tab ${tab === "integrations" ? "is-active" : ""}`}
            onClick={() => setTab("integrations")}
          >
            Integrations
          </button>
        </nav>
      </header>

      <main className="st-body">
        {tab === "general" && (
          <div className="st-stack">
            <section className="st-section">
              <h2 className="st-section-label">Behavior</h2>
              <div className="st-group">
                <div className="st-row">
                  <div className="st-row-text">
                    <div className="st-row-title">Local bridge</div>
                    <div className="st-row-sub">
                      Receive events on 127.0.0.1:4789
                    </div>
                  </div>
                  <ToggleSwitch
                    checked={listenerOn}
                    onChange={(v) =>
                      updateToggle("devhud.listenerOn", setListenerOn, v)
                    }
                    label="Local bridge"
                  />
                </div>

                <div className="st-row">
                  <div className="st-row-text">
                    <div className="st-row-title">Hide when idle</div>
                    <div className="st-row-sub">
                      Hide the HUD when no alerts remain
                    </div>
                  </div>
                  <ToggleSwitch
                    checked={quietOn}
                    onChange={(v) =>
                      updateToggle("devhud.quietOn", setQuietOn, v)
                    }
                    label="Hide when idle"
                  />
                </div>

                <div className="st-row">
                  <div className="st-row-text">
                    <div className="st-row-title">Voice reply</div>
                    <div className="st-row-sub">
                      Enable Alt+V dictation in quick reply
                    </div>
                  </div>
                  <ToggleSwitch
                    checked={voiceOn}
                    onChange={(v) =>
                      updateToggle("devhud.voiceOn", setVoiceOn, v)
                    }
                    label="Voice reply"
                  />
                </div>
              </div>
            </section>

            <section className="st-section">
              <h2 className="st-section-label">Animation</h2>
              <div className="st-group st-anim-group">
                <div className="st-seg" role="radiogroup" aria-label="Animation">
                  {ANIMATION_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      role="radio"
                      aria-checked={animMode === opt.id}
                      className={`st-seg-btn ${
                        animMode === opt.id ? "is-active" : ""
                      }`}
                      onClick={() => selectAnimMode(opt.id)}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
                <p className="st-anim-hint">{activeAnimOption.hint}</p>
              </div>
            </section>

            <div className="st-meta-row">
              <span className="st-version">
                devhud 0.1.0 · Alt+G quick reply
              </span>
              <button
                type="button"
                className={`st-link-btn ${
                  testPing === "sent"
                    ? "is-ok"
                    : testPing === "error"
                    ? "is-err"
                    : ""
                }`}
                onClick={sendTestAlert}
                disabled={testPing === "sending"}
              >
                {testPing === "sent"
                  ? "Alert sent"
                  : testPing === "sending"
                  ? "Sending..."
                  : testPing === "error"
                  ? "Failed"
                  : "Send test alert"}
              </button>
            </div>
          </div>
        )}

        {tab === "integrations" && (
          <div className="st-stack">
            <section className="st-section">
              <h2 className="st-section-label">Claude Code</h2>
              <div className="st-group">
                <div className="st-row">
                  <div className="st-row-text">
                    <div className="st-row-title">Automatic hooks</div>
                    <div className="st-row-sub">
                      Updates ~/.claude/settings.json
                    </div>
                  </div>
                  <button
                    type="button"
                    className={`st-btn ${
                      hookStatus === "connected"
                        ? "is-ok"
                        : hookStatus === "error"
                        ? "is-err"
                        : "st-btn-primary"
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
              </div>
              {hookStatus === "error" && hookError && (
                <p className="st-error">{hookError}</p>
              )}
            </section>

            <section className="st-section">
              <h2 className="st-section-label">Other harnesses</h2>
              <div className="st-group">
                {HARNESS_ITEMS.map((item) => {
                  const isOpen = expandedHarness === item.id;
                  return (
                    <div key={item.id} className="st-acc-item">
                      <div className="st-row st-acc-row">
                        <button
                          type="button"
                          className="st-acc-trigger"
                          aria-expanded={isOpen}
                          onClick={() =>
                            setExpandedHarness((curr) =>
                              curr === item.id ? null : item.id
                            )
                          }
                        >
                          {isOpen ? (
                            <ChevronDown size={14} className="st-chev" />
                          ) : (
                            <ChevronRight size={14} className="st-chev" />
                          )}
                          <span className="st-row-text">
                            <span className="st-row-title">{item.name}</span>
                            <span className="st-row-sub">{item.transport}</span>
                          </span>
                        </button>
                        <button
                          type="button"
                          className={`st-btn ${
                            copiedId === item.id ? "is-ok" : ""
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
                      {isOpen && (
                        <div className="st-snippet-wrap">
                          <code className="st-snippet">{item.snippet}</code>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          </div>
        )}
      </main>
    </div>
  );
}
