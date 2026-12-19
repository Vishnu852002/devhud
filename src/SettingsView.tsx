import { useState, useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { enable, disable, isEnabled } from "@tauri-apps/plugin-autostart";
import { check } from "@tauri-apps/plugin-updater";
import { Copy } from "lucide-react";
import { CheckDrawIcon, IconSwap } from "./Motion";
import {
  AnimationMode,
  VoiceMode,
  HARNESS_ITEMS,
  HarnessStatusItem,
  readStoredBool,
  readStoredAnimationMode,
  readStoredVoiceMode,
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
  const [autostartOn, setAutostartOn] = useState(false);
  const [updateState, setUpdateState] = useState<
    "idle" | "checking" | "latest" | "installing" | "error"
  >("idle");
  const [voiceOn, setVoiceOn] = useState(() =>
    readStoredBool("devhud.voiceOn", false)
  );
  const [voiceMode, setVoiceMode] = useState<VoiceMode>(readStoredVoiceMode);
  const [quietMode, setQuietMode] = useState(() =>
    readStoredBool("devhud.quietMode", false)
  );
  const [soundOn, setSoundOn] = useState(() =>
    readStoredBool("devhud.soundOn", false)
  );
  const [animMode, setAnimMode] = useState<AnimationMode>(
    readStoredAnimationMode
  );
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [promptTab, setPromptTab] = useState<string>(HARNESS_ITEMS[0].id);
  const [harnessStatuses, setHarnessStatuses] = useState<
    Record<string, HarnessStatusItem>
  >({});
  const [connectingHarness, setConnectingHarness] = useState<string | null>(
    null
  );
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
    invoke<HarnessStatusItem[]>("check_harness_statuses")
      .then((items) => {
        const map: Record<string, HarnessStatusItem> = {};
        for (const item of items) map[item.id] = item;
        setHarnessStatuses(map);
      })
      .catch(() => {});
    isEnabled()
      .then(setAutostartOn)
      .catch(() => {});
  }, []);

  const toggleAutostart = async (next: boolean) => {
    setAutostartOn(next);
    try {
      if (next) {
        await enable();
      } else {
        await disable();
      }
    } catch {
      setAutostartOn(!next);
    }
  };

  const checkForUpdates = async () => {
    setUpdateState("checking");
    try {
      const update = await check();
      if (!update) {
        setUpdateState("latest");
        return;
      }
      setUpdateState("installing");
      await update.downloadAndInstall();
    } catch {
      setUpdateState("error");
    }
  };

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

  const selectVoiceMode = (mode: VoiceMode) => {
    setVoiceMode(mode);
    try {
      localStorage.setItem("devhud.voiceMode", mode);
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

  const connectHarness = async (id: string) => {
    setConnectingHarness(id);
    try {
      await invoke<string>("install_harness_hook", { harness: id });
      setHarnessStatuses((prev) => ({
        ...prev,
        [id]: { id, installed: true, connected: true },
      }));
    } catch {
      // keep existing status on error
    } finally {
      setConnectingHarness(null);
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

                <div className={`st-subrow-wrap ${voiceOn ? "is-open" : ""}`} aria-hidden={!voiceOn}>
                  <div className="st-subrow-inner">
                    <div className="st-subrow">
                      <div className="st-seg st-seg-2" role="radiogroup" aria-label="Voice hotkey mode">
                        {(["hold", "toggle"] as const).map((mode) => (
                          <button
                            key={mode}
                            type="button"
                            role="radio"
                            aria-checked={voiceMode === mode}
                            tabIndex={voiceOn ? 0 : -1}
                            className={`st-seg-btn ${voiceMode === mode ? "is-active" : ""}`}
                            onClick={() => selectVoiceMode(mode)}
                          >
                            {mode === "hold" ? "Hold" : "Toggle"}
                          </button>
                        ))}
                      </div>
                      <p className="st-anim-hint">
                        {voiceMode === "hold"
                          ? "Hold Alt+V to talk, release to stop."
                          : "Press Alt+V to start and again to stop."}
                      </p>
                    </div>
                  </div>
                </div>

                <div className="st-row">
                  <div className="st-row-text">
                    <div className="st-row-title">Quiet mode</div>
                    <div className="st-row-sub">
                      Mute info alerts while keeping approvals
                    </div>
                  </div>
                  <ToggleSwitch
                    checked={quietMode}
                    onChange={(v) =>
                      updateToggle("devhud.quietMode", setQuietMode, v)
                    }
                    label="Quiet mode"
                  />
                </div>

                <div className="st-row">
                  <div className="st-row-text">
                    <div className="st-row-title">Notification sound</div>
                    <div className="st-row-sub">
                      Play a subtle chime on new alerts
                    </div>
                  </div>
                  <ToggleSwitch
                    checked={soundOn}
                    onChange={(v) =>
                      updateToggle("devhud.soundOn", setSoundOn, v)
                    }
                    label="Notification sound"
                  />
                </div>

                <div className="st-row">
                  <div className="st-row-text">
                    <div className="st-row-title">Launch at startup</div>
                    <div className="st-row-sub">
                      Start devhud automatically with Windows
                    </div>
                  </div>
                  <ToggleSwitch
                    checked={autostartOn}
                    onChange={toggleAutostart}
                    label="Launch at startup"
                  />
                </div>
              </div>
              <p className="st-note">
                The window stays hidden until a notification arrives. Alt+G
                opens quick reply at any time.
              </p>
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
              <div className="st-version">
                <span>devhud v0.2.0 · Alt+G quick reply</span>
                <span>
                  made with ❤️ by{" "}
                  <a
                    href="https://github.com/Vishnu852002"
                    target="_blank"
                    rel="noreferrer"
                  >
                    Vishnu
                  </a>
                </span>
              </div>
              <div style={{ display: "flex", gap: "12px" }}>
                <button
                  type="button"
                  className={`st-link-btn ${
                    updateState === "latest"
                      ? "is-ok"
                      : updateState === "error"
                      ? "is-err"
                      : ""
                  }`}
                  onClick={checkForUpdates}
                  disabled={
                    updateState === "checking" || updateState === "installing"
                  }
                >
                  {updateState === "checking"
                    ? "Checking..."
                    : updateState === "installing"
                    ? "Installing..."
                    : updateState === "latest"
                    ? "Up to date"
                    : updateState === "error"
                    ? "Update failed"
                    : "Check for updates"}
                </button>
                <button
                  type="button"
                  className={`st-link-btn ${
                    testPing === "sent"
                      ? "is-ok is-confirming"
                      : testPing === "error"
                      ? "is-err"
                      : ""
                  }`}
                  onClick={sendTestAlert}
                  disabled={testPing === "sending"}
                >
                  {testPing === "sent" && (
                    <CheckDrawIcon size={11} />
                  )}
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
          </div>
        )}

        {tab === "integrations" && (() => {
          const activePrompt =
            HARNESS_ITEMS.find((item) => item.id === promptTab) ??
            HARNESS_ITEMS[0];
          const shortLabels: Record<string, string> = {
            codex: "Codex",
            opencode: "OpenCode",
            "hermes-openclaw": "Hermes",
            "cursor-grok": "Cursor",
            "grok-bot-others": "Other",
          };
          return (
            <div className="st-stack">
              <section className="st-section">
                <h2 className="st-section-label">Setup prompts</h2>
                <div className="st-group st-anim-group">
                  <div className="st-seg st-seg-5" role="tablist" aria-label="Setup prompts">
                    {HARNESS_ITEMS.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        role="tab"
                        aria-selected={activePrompt.id === item.id}
                        className={`st-seg-btn ${
                          activePrompt.id === item.id ? "is-active" : ""
                        }`}
                        onClick={() => setPromptTab(item.id)}
                      >
                        {shortLabels[item.id] ?? item.name}
                      </button>
                    ))}
                  </div>
                  <div className="st-row" style={{ padding: "8px 2px 6px" }}>
                    <div className="st-row-text">
                      <div className="st-row-title">{activePrompt.name}</div>
                      <div className="st-row-sub">{activePrompt.subtitle}</div>
                    </div>
                    <button
                      type="button"
                      className={`st-btn ${
                        copiedId === activePrompt.id ? "is-ok is-confirming" : ""
                      }`}
                      onClick={() =>
                        copySnippet(activePrompt.id, activePrompt.snippet)
                      }
                    >
                      <IconSwap activeKey={copiedId === activePrompt.id ? "copied" : "copy"}>
                        {copiedId === activePrompt.id ? (
                          <CheckDrawIcon size={12} />
                        ) : (
                          <Copy size={12} />
                        )}
                      </IconSwap>
                      <span>
                        {copiedId === activePrompt.id ? "Copied" : "Copy"}
                      </span>
                    </button>
                  </div>
                  <div className="st-snippet-wrap" style={{ padding: "0 2px 2px" }}>
                    <code className="st-snippet">{activePrompt.snippet}</code>
                  </div>
                </div>
              </section>

              <section className="st-section">
                <h2 className="st-section-label">1-click setup (experimental)</h2>
                <div className="st-group">
                  {[
                    {
                      id: "claude",
                      name: "Claude Code",
                      subtitle: "CLI & ~/.claude/settings.json",
                    },
                    {
                      id: "codex",
                      name: "Codex",
                      subtitle: "CLI & ~/.codex/config.toml",
                    },
                    {
                      id: "opencode",
                      name: "OpenCode",
                      subtitle: "CLI & ~/.config/opencode/opencode.json",
                    },
                  ].map((tool) => {
                    const st = harnessStatuses[tool.id];
                    const installed = st?.installed ?? false;
                    const connected = st?.connected ?? false;
                    const isConnecting = connectingHarness === tool.id;
                    return (
                      <div key={tool.id} className="st-row">
                        <div className="st-row-text">
                          <div className="st-row-title">{tool.name}</div>
                          <div className="st-row-sub">{tool.subtitle}</div>
                        </div>
                        <button
                          type="button"
                          className={`st-btn ${
                            connected
                              ? "is-ok"
                              : installed
                              ? "st-btn-primary"
                              : ""
                          }`}
                          onClick={() => connectHarness(tool.id)}
                          disabled={!installed || connected || isConnecting}
                        >
                          {connected ? (
                            <>
                              <CheckDrawIcon size={12} />
                              <span>Connected</span>
                            </>
                          ) : isConnecting
                            ? "Connecting..."
                            : installed
                            ? "Connect"
                            : "Not installed"}
                        </button>
                      </div>
                    );
                  })}
                </div>
                <p className="st-note">
                  Edits local config files directly. If your tool already has
                  custom hooks, use the setup prompt above instead.
                </p>
              </section>
            </div>
          );
        })()}
      </main>
    </div>
  );
}
