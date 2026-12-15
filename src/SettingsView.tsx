import { useState, useEffect, useLayoutEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Copy,
  Check,
  Send,
  Play,
  RotateCcw,
  Radio,
  Cpu,
  Bot,
  AlertCircle,
} from "lucide-react";
import { GenieMeshCanvas } from "./genie/GenieMeshCanvas";
import {
  captureHudPanelTexture,
  HudTextureCapture,
} from "./genie/hudSnapshot";
import {
  AnimationMode,
  HARNESS_ITEMS,
  readStoredBool,
  readStoredAnimationMode,
} from "./types";

type DeckTab = "bridge" | "harnesses" | "motion" | "system";

const DECK_TABS: { id: DeckTab; keyHint: string; label: string }[] = [
  { id: "bridge", keyHint: "1", label: "Bridge" },
  { id: "harnesses", keyHint: "2", label: "Harnesses" },
  { id: "motion", keyHint: "3", label: "Motion" },
  { id: "system", keyHint: "4", label: "System" },
];

const ANIMATION_OPTIONS: {
  id: AnimationMode;
  label: string;
  spec: string;
  desc: string;
}[] = [
  {
    id: "liquid",
    label: "Genie Mesh",
    spec: "WebGL2 · 24×48 · 380ms",
    desc: "Subdivided cubic Bézier funnel mesh pouring from the top notch.",
  },
  {
    id: "subtle",
    label: "Crisp Snap",
    spec: "Compositor · 170ms",
    desc: "Fast opacity and top-anchored scale settle with zero warp.",
  },
  {
    id: "none",
    label: "Instant",
    spec: "0ms · Zero motion",
    desc: "Immediate mount/unmount. Auto-used with OS Reduced Motion.",
  },
];

function DetentSwitch({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
}) {
  return (
    <label className="dh-switch" aria-label={label}>
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className="dh-switch-well">
        <span className={`dh-switch-pip ${checked ? "is-on" : ""}`} />
        <span className="dh-switch-thumb" />
      </span>
    </label>
  );
}

export function SettingsView() {
  const [tab, setTab] = useState<DeckTab>("bridge");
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

  // Interactive Motion Lab preview state
  const [labPhase, setLabPhase] = useState<
    "open" | "opening" | "closing" | "collapsed"
  >("open");
  const [labSlowMo, setLabSlowMo] = useState(false);
  const [labCapture, setLabCapture] = useState<HudTextureCapture | null>(null);
  const [labTelemetry, setLabTelemetry] = useState({ progress: 0, fps: 60 });
  const [webglReady] = useState(() => {
    try {
      const c = document.createElement("canvas");
      return Boolean(c.getContext("webgl"));
    } catch {
      return false;
    }
  });
  const [osReducedMotion, setOsReducedMotion] = useState(() => {
    try {
      return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    } catch {
      return false;
    }
  });

  const labTriggerRef = useRef<HTMLDivElement>(null);
  const labPanelRef = useRef<HTMLDivElement>(null);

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

  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onChange = () => setOsReducedMotion(mq.matches);
    mq.addEventListener?.("change", onChange);
    return () => mq.removeEventListener?.("change", onChange);
  }, []);

  // Keyboard shortcuts 1-4 for instant tab switching
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.key === "1") setTab("bridge");
      else if (e.key === "2") setTab("harnesses");
      else if (e.key === "3") setTab("motion");
      else if (e.key === "4") setTab("system");
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useLayoutEffect(() => {
    if (
      tab === "motion" &&
      animMode === "liquid" &&
      labPhase === "opening" &&
      !labCapture &&
      labPanelRef.current
    ) {
      const cap = captureHudPanelTexture(
        labPanelRef.current,
        labTriggerRef.current
      );
      if (cap) setLabCapture(cap);
    }
  }, [tab, animMode, labPhase, labCapture]);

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
    setLabCapture(null);
    setLabPhase("open");
  };

  const triggerLabToggle = (target: "open" | "close") => {
    if (animMode === "none") {
      setLabCapture(null);
      setLabPhase(target === "open" ? "open" : "collapsed");
      setLabTelemetry({ progress: target === "open" ? 0 : 1, fps: 60 });
      return;
    }

    if (animMode === "subtle") {
      setLabCapture(null);
      setLabPhase(target === "open" ? "opening" : "closing");
      window.setTimeout(
        () => setLabPhase(target === "open" ? "open" : "collapsed"),
        target === "open" ? 180 : 140
      );
      return;
    }

    if (target === "close") {
      if (labPhase === "open" && labPanelRef.current) {
        const cap = captureHudPanelTexture(
          labPanelRef.current,
          labTriggerRef.current
        );
        if (cap) setLabCapture(cap);
      }
      setLabPhase("closing");
    } else {
      setLabPhase("opening");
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

  const activeMotionLabel =
    animMode === "liquid"
      ? "GENIE WEBGL"
      : animMode === "subtle"
      ? "CRISP SNAP"
      : "INSTANT";

  return (
    <div className="dh-deck">
      {/* Top Command Bar */}
      <header className="dh-topbar">
        <div className="dh-brand">
          <span
            className={`dh-led ${listenerOn ? "is-ok" : "is-muted"}`}
            aria-hidden="true"
          />
          <span className="dh-wordmark">DEVHUD</span>
          <span className="dh-rev">0.1.0</span>
        </div>

        <nav className="dh-seg" aria-label="Deck views">
          {DECK_TABS.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`dh-seg-btn ${tab === item.id ? "is-active" : ""}`}
              onClick={() => setTab(item.id)}
            >
              <span className="dh-seg-key">{item.keyHint}</span>
              <span>{item.label}</span>
            </button>
          ))}
        </nav>

        <button
          type="button"
          className={`dh-btn dh-btn-action ${
            testPing === "sent"
              ? "is-success"
              : testPing === "error"
              ? "is-danger"
              : ""
          }`}
          onClick={sendTestAlert}
          disabled={testPing === "sending"}
        >
          <Send size={11} />
          <span>
            {testPing === "sent"
              ? "Dispatched"
              : testPing === "sending"
              ? "Sending..."
              : testPing === "error"
              ? "Failed"
              : "Test Alert"}
          </span>
        </button>
      </header>

      {/* Main Instrument Canvas */}
      <main className="dh-canvas">
        {tab === "bridge" && (
          <div className="dh-bento-bridge">
            <div className="dh-bento-top">
              <section className="dh-module dh-module-primary">
                <div className="dh-module-head">
                  <div>
                    <span className="dh-eyebrow">LOOPBACK SERVER</span>
                    <h2>Local Harness Bridge</h2>
                  </div>
                  <DetentSwitch
                    checked={listenerOn}
                    onChange={(v) =>
                      updateToggle("devhud.listenerOn", setListenerOn, v)
                    }
                    label="Local Harness Bridge"
                  />
                </div>
                <p className="dh-desc">
                  Binds loopback HTTP to ingest agent notifications and queue
                  quick replies without stealing game or editor focus.
                </p>
                <div className="dh-spec-well">
                  <div className="dh-spec-row">
                    <span className="dh-spec-key">LISTEN</span>
                    <span className="dh-mono-val">127.0.0.1:4789</span>
                    <span
                      className={`dh-status-chip ${
                        listenerOn ? "is-ok" : "is-paused"
                      }`}
                    >
                      {listenerOn ? "ONLINE" : "PAUSED"}
                    </span>
                  </div>
                  <div className="dh-chip-row">
                    <span className="dh-chip">POST /event</span>
                    <span className="dh-chip">GET /reply</span>
                    <span className="dh-chip">ORIGIN-REJECT</span>
                  </div>
                </div>
              </section>

              <section className="dh-module">
                <div className="dh-module-head">
                  <div>
                    <span className="dh-eyebrow">NOTCH PRESENCE</span>
                    <h2>Quiet Mode</h2>
                  </div>
                  <DetentSwitch
                    checked={quietOn}
                    onChange={(v) =>
                      updateToggle("devhud.quietOn", setQuietOn, v)
                    }
                    label="Quiet Mode"
                  />
                </div>
                <p className="dh-desc">
                  Collapses and hides the top-edge HUD window completely whenever
                  the alert queue reaches zero.
                </p>
                <div className="dh-quiet-meter">
                  <div className="dh-quiet-bar">
                    <span
                      className={`dh-quiet-pill ${
                        quietOn ? "is-hidden-idle" : "is-always"
                      }`}
                    >
                      {quietOn ? "IDLE -> HIDDEN" : "IDLE -> PERSISTENT"}
                    </span>
                  </div>
                  <span className="dh-quiet-note">
                    5s auto-hide pauses while expanded or typing
                  </span>
                </div>
              </section>
            </div>

            <section className="dh-module dh-module-wide">
              <div className="dh-wide-split">
                <div className="dh-wide-left">
                  <div className="dh-module-head">
                    <div>
                      <span className="dh-eyebrow">SPEECH CAPTURE</span>
                      <h2>Push-to-Talk Voice</h2>
                    </div>
                    <DetentSwitch
                      checked={voiceOn}
                      onChange={(v) =>
                        updateToggle("devhud.voiceOn", setVoiceOn, v)
                      }
                      label="Push-to-Talk Voice"
                    />
                  </div>
                  <p className="dh-desc">
                    Arms global <kbd className="dh-kbd">Alt+V</kbd> dictation in
                    the quick-reply bar. Disarmed by default so stray keypresses
                    never steal focus.
                  </p>
                </div>

                <div className="dh-hotkey-matrix">
                  <div className="dh-hotkey-row">
                    <span className="dh-hotkey-label">Quick Reply</span>
                    <kbd className="dh-kbd">Alt + G</kbd>
                  </div>
                  <div className="dh-hotkey-row">
                    <span className="dh-hotkey-label">Voice Dictation</span>
                    <kbd
                      className={`dh-kbd ${voiceOn ? "is-armed" : "is-gated"}`}
                    >
                      Alt + V
                    </kbd>
                  </div>
                  <div className="dh-hotkey-row">
                    <span className="dh-hotkey-label">Dismiss & Blur</span>
                    <kbd className="dh-kbd">Esc</kbd>
                  </div>
                </div>
              </div>
            </section>
          </div>
        )}

        {tab === "harnesses" && (
          <div className="dh-harnesses">
            <section className="dh-module dh-hook-hero">
              <div className="dh-hook-left">
                <div className="dh-hook-title">
                  <span className="dh-eyebrow">AUTO-INSTALLER</span>
                  <div className="dh-hook-name-row">
                    <h2>Claude Code</h2>
                    <span className="dh-chip">~/.claude/settings.json</span>
                  </div>
                </div>
                <p className="dh-desc">
                  Merges loopback HTTP hooks without disturbing existing entries:
                  <span className="dh-inline-chips">
                    <span className="dh-chip">Stop</span>
                    <span className="dh-chip">Notification</span>
                    <span className="dh-chip">PermissionRequest</span>
                  </span>
                </p>
              </div>
              <button
                type="button"
                className={`dh-btn ${
                  hookStatus === "connected"
                    ? "is-success"
                    : hookStatus === "error"
                    ? "is-danger"
                    : "dh-btn-primary"
                }`}
                onClick={connectClaude}
                disabled={hookStatus === "connecting"}
              >
                {hookStatus === "connected"
                  ? "Connected"
                  : hookStatus === "connecting"
                  ? "Installing..."
                  : hookStatus === "error"
                  ? "Retry"
                  : "Connect"}
              </button>
            </section>

            {hookStatus === "error" && hookError && (
              <div className="dh-error-bar">{hookError}</div>
            )}

            <div className="dh-harness-grid">
              {HARNESS_ITEMS.map((item) => (
                <article key={item.id} className="dh-module dh-harness-card">
                  <div className="dh-harness-head">
                    <div>
                      <h3>{item.name}</h3>
                      <span className="dh-harness-sub">{item.subtitle}</span>
                    </div>
                    <span className="dh-chip">{item.transport}</span>
                  </div>
                  <div className="dh-code-well">
                    <code className="dh-code-text">{item.snippet}</code>
                  </div>
                  <div className="dh-harness-foot">
                    <span className="dh-mono-muted">127.0.0.1:4789/event</span>
                    <button
                      type="button"
                      className={`dh-btn ${
                        copiedId === item.id ? "is-success" : ""
                      }`}
                      onClick={() => copySnippet(item.id, item.snippet)}
                    >
                      {copiedId === item.id ? (
                        <Check size={11} />
                      ) : (
                        <Copy size={11} />
                      )}
                      <span>{copiedId === item.id ? "Copied" : "Copy"}</span>
                    </button>
                  </div>
                </article>
              ))}
            </div>
          </div>
        )}

        {tab === "motion" && (
          <div className="dh-motion-lab">
            <section className="dh-stage-card">
              <div className="dh-stage-bar">
                <span className="dh-eyebrow">LIVE MESH STAGE</span>
                <div className="dh-stage-controls">
                  <button
                    type="button"
                    className={`dh-mini-btn ${labSlowMo ? "is-active" : ""}`}
                    onClick={() => setLabSlowMo((s) => !s)}
                  >
                    0.25×
                  </button>
                  <button
                    type="button"
                    className="dh-mini-btn"
                    onClick={() =>
                      triggerLabToggle(
                        labPhase === "collapsed" || labPhase === "closing"
                          ? "open"
                          : "close"
                      )
                    }
                  >
                    {labPhase === "collapsed" || labPhase === "closing" ? (
                      <>
                        <Play size={10} /> Open
                      </>
                    ) : (
                      <>
                        <RotateCcw size={10} /> Collapse
                      </>
                    )}
                  </button>
                </div>
              </div>

              <div className="dh-stage-viewport">
                <div ref={labTriggerRef} className="hud-trigger is-lab">
                  <span className="hud-dot is-alert" />
                  <span className="hud-trigger-label">2 alerts</span>
                  <span className="hud-timer">1m</span>
                </div>

                {labPhase !== "collapsed" && (
                  <div
                    ref={labPanelRef}
                    className={`hud-panel hud-panel-lab anim-${animMode} state-${labPhase}`}
                  >
                    {animMode === "liquid" &&
                      (labPhase === "opening" || labPhase === "closing") &&
                      labCapture && (
                        <GenieMeshCanvas
                          className="hud-genie-canvas"
                          capture={labCapture}
                          targetProgress={labPhase === "closing" ? 1 : 0}
                          durationMs={
                            (labPhase === "closing" ? 300 : 380) *
                            (labSlowMo ? 4 : 1)
                          }
                          onTelemetry={(progress, fps) =>
                            setLabTelemetry({ progress, fps })
                          }
                          onComplete={(reached) => {
                            setLabCapture(null);
                            setLabPhase(reached === 0 ? "open" : "collapsed");
                          }}
                        />
                      )}

                    <div
                      className="hud-visor"
                      style={{
                        visibility:
                          animMode === "liquid" &&
                          (labPhase === "opening" || labPhase === "closing") &&
                          labCapture
                            ? "hidden"
                            : "visible",
                      }}
                    >
                      <div className="hud-feed">
                        <div className="feed-item">
                          <span className="feed-severity sev-ci" />
                          <AlertCircle size={13} className="icon-ci" />
                          <div className="feed-body">
                            <div className="feed-title">
                              Tests failed: auth.test.ts:42
                            </div>
                            <div className="feed-meta">
                              <span>Vishnu852002/maindomain</span>
                              <span className="feed-sep">·</span>
                              <span>1m</span>
                            </div>
                          </div>
                        </div>
                        <div className="feed-item">
                          <span className="feed-severity sev-agent" />
                          <Bot size={13} className="icon-agent" />
                          <div className="feed-body">
                            <div className="feed-title">
                              Waiting: approve deploy
                            </div>
                            <div className="feed-meta">
                              <span>Dev (OpenBot)</span>
                              <span className="feed-sep">·</span>
                              <span>now</span>
                            </div>
                            <div className="feed-actions">
                              <span className="feed-btn feed-btn-approve">
                                Approve
                              </span>
                              <span className="feed-btn feed-btn-deny">
                                Deny
                              </span>
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </div>

              <div className="dh-stage-telemetry">
                <span>PHASE: {labPhase.toUpperCase()}</span>
                <span>
                  PROGRESS: {Math.round(labTelemetry.progress * 100)}%
                </span>
                <span>FPS: {labTelemetry.fps}</span>
              </div>
            </section>

            <section className="dh-motion-modes">
              {ANIMATION_OPTIONS.map((opt) => {
                const selected = animMode === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    className={`dh-mode-card ${selected ? "is-selected" : ""}`}
                    onClick={() => selectAnimMode(opt.id)}
                  >
                    <div className="dh-mode-head">
                      <span className="dh-mode-title">{opt.label}</span>
                      <span className="dh-chip">{opt.spec}</span>
                    </div>
                    <p className="dh-mode-desc">{opt.desc}</p>
                  </button>
                );
              })}
            </section>
          </div>
        )}

        {tab === "system" && (
          <div className="dh-system-wrap">
            <div className="dh-system-grid">
              <section className="dh-module">
                <div className="dh-module-head">
                  <div>
                    <span className="dh-eyebrow">RUNTIME TELEMETRY</span>
                    <h2>Engine & Capabilities</h2>
                  </div>
                  <Cpu size={14} className="dh-icon-muted" />
                </div>
                <div className="dh-spec-list">
                  <div className="dh-spec-line">
                    <span>Application</span>
                    <span className="dh-mono-val">devhud v0.1.0</span>
                  </div>
                  <div className="dh-spec-line">
                    <span>WebGL Mesh</span>
                    <span className="dh-mono-val">
                      {webglReady ? "Ready (24×48)" : "Unavailable"}
                    </span>
                  </div>
                  <div className="dh-spec-line">
                    <span>Reduced Motion</span>
                    <span className="dh-mono-val">
                      {osReducedMotion ? "OS Enabled" : "Normal"}
                    </span>
                  </div>
                  <div className="dh-spec-line">
                    <span>Loopback Bind</span>
                    <span className="dh-mono-val">127.0.0.1:4789</span>
                  </div>
                </div>
              </section>

              <section className="dh-module">
                <div className="dh-module-head">
                  <div>
                    <span className="dh-eyebrow">WINDOW & FOCUS</span>
                    <h2>Interaction Rules</h2>
                  </div>
                  <Radio size={14} className="dh-icon-muted" />
                </div>
                <div className="dh-spec-list">
                  <div className="dh-spec-line">
                    <span>Idle Focusable</span>
                    <span className="dh-mono-val">false (non-stealing)</span>
                  </div>
                  <div className="dh-spec-line">
                    <span>Outside Click</span>
                    <span className="dh-mono-val">Collapses & blurs</span>
                  </div>
                  <div className="dh-spec-line">
                    <span>Quick Reply</span>
                    <kbd className="dh-kbd">Alt + G</kbd>
                  </div>
                  <div className="dh-spec-line">
                    <span>Voice Reply</span>
                    <kbd className="dh-kbd">Alt + V</kbd>
                  </div>
                </div>
              </section>
            </div>

            <section className="dh-module">
              <div className="dh-module-head">
                <div>
                  <span className="dh-eyebrow">BRIDGE PROTOCOL</span>
                  <h2>Local Event & Reply Contract</h2>
                </div>
                <span className="dh-chip">MAX 4KB · LOOPBACK ONLY</span>
              </div>
              <div className="dh-protocol-grid">
                <div className="dh-protocol-cell">
                  <span className="dh-spec-key">INGEST · POST /event</span>
                  <code className="dh-mono-sub">
                    {`{"kind":"ci|pr|agent","repo":"...","summary":"...","actionable":bool}`}
                  </code>
                </div>
                <div className="dh-protocol-cell">
                  <span className="dh-spec-key">DRAIN · GET /reply</span>
                  <code className="dh-mono-sub">
                    FIFO 32-item queue of user replies & Approve/Deny decisions
                  </code>
                </div>
              </div>
            </section>
          </div>
        )}
      </main>

      {/* Bottom Telemetry Strip */}
      <footer className="dh-statusbar">
        <button
          type="button"
          className="dh-status-item"
          onClick={() => setTab("bridge")}
        >
          <span className={`dh-led ${listenerOn ? "is-ok" : "is-paused"}`} />
          <span>127.0.0.1:4789</span>
        </button>
        <span className="dh-status-sep">·</span>
        <button
          type="button"
          className="dh-status-item"
          onClick={() => setTab("bridge")}
        >
          <span>VOICE {voiceOn ? "ARMED" : "OFF"}</span>
        </button>
        <span className="dh-status-sep">·</span>
        <button
          type="button"
          className="dh-status-item"
          onClick={() => setTab("motion")}
        >
          <span>MOTION {activeMotionLabel}</span>
        </button>
        <span className="dh-status-sep">·</span>
        <button
          type="button"
          className="dh-status-item"
          onClick={() => setTab("bridge")}
        >
          <span>QUIET {quietOn ? "ON" : "OFF"}</span>
        </button>
      </footer>
    </div>
  );
}
