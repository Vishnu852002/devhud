import {
  useState,
  useEffect,
  useLayoutEffect,
  useRef,
  useCallback,
} from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  AlertCircle,
  GitPullRequest,
  Bot,
  X,
  RotateCw,
  ChevronDown,
  ChevronUp,
  Mic,
  Send,
} from "lucide-react";
import { SettingsView } from "./SettingsView";
import { GenieMeshCanvas } from "./genie/GenieMeshCanvas";
import {
  captureHudPanelTexture,
  HudTextureCapture,
} from "./genie/hudSnapshot";
import {
  AlertKind,
  AnimationMode,
  HudAlert,
  HudPhase,
  INITIAL_ALERTS,
  formatElapsed,
  readStoredAnimationMode,
  readStoredBool,
} from "./types";
import "./App.css";

const HUD_WINDOW_WIDTH = 372;
const HUD_COLLAPSED_HEIGHT = 30;
const HUD_MIN_COLLAPSED_WIDTH = 84;
const HUD_MIN_EXPANDED_HEIGHT = 88;
const HUD_MAX_EXPANDED_HEIGHT = 540;

const GENIE_OPEN_MS = 380;
const GENIE_CLOSE_MS = 300;
const SUBTLE_OPEN_MS = 170;
const SUBTLE_CLOSE_MS = 130;

function AlertGlyph({ kind }: { kind: AlertKind }) {
  if (kind === "ci") {
    return <AlertCircle size={13} className="feed-glyph icon-ci" />;
  }
  if (kind === "pr") {
    return <GitPullRequest size={13} className="feed-glyph icon-pr" />;
  }
  return <Bot size={13} className="feed-glyph icon-agent" />;
}

function prefersReducedMotion(): boolean {
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

function App() {
  if (getCurrentWindow().label === "settings") {
    return <SettingsView />;
  }

  const [alerts, setAlerts] = useState<HudAlert[]>(INITIAL_ALERTS);
  const [phase, setPhase] = useState<HudPhase>("collapsed");
  const [interactive, setInteractive] = useState(false);
  const [replyOpen, setReplyOpen] = useState(false);
  const [replyText, setReplyText] = useState("");
  const [listening, setListening] = useState(false);
  const [quietOn, setQuietOn] = useState(() =>
    readStoredBool("devhud.quietOn", true)
  );
  const [voiceOn, setVoiceOn] = useState(() =>
    readStoredBool("devhud.voiceOn", false)
  );
  const [animMode, setAnimMode] = useState<AnimationMode>(
    readStoredAnimationMode
  );
  const [reducedMotion, setReducedMotion] = useState(prefersReducedMotion);
  const [now, setNow] = useState(Date.now());
  const [toast, setToast] = useState<string | null>(null);
  const [genieCapture, setGenieCapture] = useState<HudTextureCapture | null>(
    null
  );
  const [viewportW, setViewportW] = useState<number>(() => window.innerWidth);

  const inputRef = useRef<HTMLInputElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const toastTimerRef = useRef<number | null>(null);
  const phaseTimerRef = useRef<number | null>(null);
  const phaseRef = useRef<HudPhase>(phase);
  const animModeRef = useRef<AnimationMode>(animMode);
  const interactiveRef = useRef<boolean>(interactive);

  phaseRef.current = phase;
  animModeRef.current = animMode;
  interactiveRef.current = interactive;

  const effectiveAnim: AnimationMode =
    animMode === "none" || reducedMotion ? "none" : animMode;

  const isVisibleSurface = phase !== "collapsed";
  const isClosing = phase === "closing";
  const isGenieActive =
    effectiveAnim === "liquid" && (phase === "opening" || phase === "closing");

  const clearPhaseTimer = () => {
    if (phaseTimerRef.current !== null) {
      window.clearTimeout(phaseTimerRef.current);
      phaseTimerRef.current = null;
    }
  };

  const getLiveAnimMode = (): AnimationMode =>
    animModeRef.current === "none" || prefersReducedMotion()
      ? "none"
      : animModeRef.current;

  const finishClose = useCallback(() => {
    clearPhaseTimer();
    phaseRef.current = "collapsed";
    interactiveRef.current = false;
    setPhase("collapsed");
    setInteractive(false);
    setReplyOpen(false);
    setListening(false);
    setGenieCapture(null);
    invoke("set_hud_focusable", { focusable: false }).catch(() => {});
  }, []);

  const openHud = useCallback((interactiveFocus: boolean) => {
    const wasClosing = phaseRef.current === "closing";
    clearPhaseTimer();
    if (interactiveFocus) {
      interactiveRef.current = true;
      setInteractive(true);
      invoke("set_hud_focusable", { focusable: true }).catch(() => {});
    } else if (wasClosing) {
      interactiveRef.current = false;
      setInteractive(false);
      setReplyOpen(false);
      setListening(false);
      invoke("set_hud_focusable", { focusable: false }).catch(() => {});
    }

    const mode = getLiveAnimMode();
    if (mode === "none") {
      setGenieCapture(null);
      phaseRef.current = "open";
      setPhase("open");
      return;
    }

    phaseRef.current = "opening";
    setPhase("opening");

    if (mode === "subtle") {
      phaseTimerRef.current = window.setTimeout(() => {
        phaseRef.current = "open";
        setPhase("open");
        phaseTimerRef.current = null;
      }, SUBTLE_OPEN_MS + 20);
    } else {
      phaseTimerRef.current = window.setTimeout(() => {
        if (phaseRef.current === "opening") {
          phaseRef.current = "open";
          setPhase("open");
          setGenieCapture(null);
        }
        phaseTimerRef.current = null;
      }, GENIE_OPEN_MS + 220);
    }
  }, []);

  const closeHud = useCallback(() => {
    const curr = phaseRef.current;
    if (curr === "collapsed" || curr === "closing") return;
    clearPhaseTimer();
    interactiveRef.current = false;
    setInteractive(false);
    setListening(false);
    invoke("set_hud_focusable", { focusable: false }).catch(() => {});

    const mode = getLiveAnimMode();
    if (mode === "none") {
      finishClose();
      return;
    }

    if (mode === "liquid" && curr === "open" && panelRef.current) {
      const cap = captureHudPanelTexture(panelRef.current, triggerRef.current);
      if (cap) {
        setGenieCapture(cap);
      }
    }

    phaseRef.current = "closing";
    setPhase("closing");

    if (mode === "subtle") {
      phaseTimerRef.current = window.setTimeout(() => {
        finishClose();
      }, SUBTLE_CLOSE_MS + 20);
    } else {
      phaseTimerRef.current = window.setTimeout(() => {
        if (phaseRef.current === "closing") {
          finishClose();
        }
      }, GENIE_CLOSE_MS + 220);
    }
  }, [finishClose]);

  useLayoutEffect(() => {
    if (
      effectiveAnim === "liquid" &&
      phase === "opening" &&
      !genieCapture &&
      panelRef.current &&
      viewportW >= HUD_WINDOW_WIDTH - 8
    ) {
      const cap = captureHudPanelTexture(panelRef.current, triggerRef.current);
      if (cap) {
        setGenieCapture(cap);
      }
    }
  }, [effectiveAnim, phase, genieCapture, alerts, replyOpen, viewportW]);

  const handleGenieComplete = useCallback(
    (reached: 0 | 1) => {
      clearPhaseTimer();
      if (reached === 0 && phaseRef.current === "opening") {
        phaseRef.current = "open";
        setPhase("open");
        setGenieCapture(null);
      } else if (reached === 1 && phaseRef.current === "closing") {
        finishClose();
      }
    },
    [finishClose]
  );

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
    invoke("set_voice_enabled", { enabled: voiceOn }).catch(() => {});
  }, [voiceOn]);

  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onChange = () => setReducedMotion(mq.matches);
    mq.addEventListener?.("change", onChange);
    return () => mq.removeEventListener?.("change", onChange);
  }, []);

  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === "devhud.quietOn") {
        setQuietOn(e.newValue === null ? true : e.newValue === "true");
      } else if (e.key === "devhud.voiceOn") {
        setVoiceOn(e.newValue === "true");
      } else if (e.key === "devhud.animationMode") {
        const v = e.newValue;
        setAnimMode(v === "subtle" || v === "none" ? v : "liquid");
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  useEffect(() => {
    invoke("set_tray_tooltip", { count: alerts.length }).catch(() => {});
  }, [alerts.length]);

  useEffect(() => {
    invoke("set_auto_hide_paused", {
      paused: interactive || replyOpen,
    }).catch(() => {});
  }, [interactive, replyOpen]);

  useEffect(() => {
    const win = getCurrentWindow();
    if (quietOn && alerts.length === 0 && !replyOpen && !isVisibleSurface) {
      win.hide().catch(() => {});
    } else {
      win.show().catch(() => {});
    }
  }, [quietOn, alerts.length, replyOpen, isVisibleSurface]);

  useEffect(() => {
    if (!isVisibleSurface && !replyOpen) return;
    const unlisten = getCurrentWindow().onFocusChanged(({ payload: focused }) => {
      if (!focused && interactiveRef.current) {
        closeHud();
      }
    });
    return () => {
      unlisten.then((fn) => fn()).catch(() => {});
    };
  }, [isVisibleSurface, replyOpen, closeHud]);

  useEffect(() => {
    const onResize = () => setViewportW(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const hasAlerts = alerts.length > 0;
  const latestElapsed = hasAlerts ? formatElapsed(now - alerts[0].createdAt) : "";

  useEffect(() => {
    const syncSize = () => {
      if (!isVisibleSurface && !replyOpen) {
        const triggerEl = triggerRef.current;
        const rect = triggerEl?.getBoundingClientRect();
        const isTriggerExpanded = Boolean(
          triggerEl?.matches(":hover") || triggerEl?.matches(":focus-visible")
        );
        const width = Math.max(
          HUD_MIN_COLLAPSED_WIDTH,
          Math.ceil(rect?.width ?? 104) + (isTriggerExpanded ? 6 : 20)
        );
        const height = Math.max(
          HUD_COLLAPSED_HEIGHT,
          Math.ceil(rect?.height ?? 24) + 6
        );
        invoke("set_hud_bounds", { width, height }).catch(() => {});
        return;
      }
      const measured = rootRef.current?.scrollHeight ?? 200;
      const height = Math.min(
        HUD_MAX_EXPANDED_HEIGHT,
        Math.max(HUD_MIN_EXPANDED_HEIGHT, Math.ceil(measured) + 6)
      );
      invoke("set_hud_bounds", { width: HUD_WINDOW_WIDTH, height })
        .then(() => {
          setViewportW(window.innerWidth);
        })
        .catch(() => {});
    };

    const raf = requestAnimationFrame(syncSize);
    const el = rootRef.current;
    if (!el || typeof ResizeObserver === "undefined") {
      return () => cancelAnimationFrame(raf);
    }
    const observer = new ResizeObserver(() => {
      if (isVisibleSurface || replyOpen) {
        syncSize();
      }
    });
    observer.observe(el);
    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
    };
  }, [isVisibleSurface, replyOpen, alerts, toast, latestElapsed]);

  useEffect(() => {
    if (alerts.length === 0) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [alerts.length]);

  useEffect(() => {
    const openQuickReply = () => {
      setReplyOpen(true);
      setListening(false);
      openHud(true);
      setTimeout(() => inputRef.current?.focus(), 40);
    };
    const toggleVoiceReply = () => {
      if (!voiceOn) return;
      setReplyOpen(true);
      setListening((prev) => !prev);
      openHud(true);
      setTimeout(() => inputRef.current?.focus(), 40);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.altKey && (e.key === "g" || e.key === "G")) {
        e.preventDefault();
        openQuickReply();
      } else if (e.altKey && (e.key === "v" || e.key === "V")) {
        e.preventDefault();
        toggleVoiceReply();
      } else if (e.key === "Escape" && (isVisibleSurface || replyOpen)) {
        closeHud();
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
  }, [isVisibleSurface, replyOpen, voiceOn, openHud, closeHud]);

  useEffect(() => {
    if (!listening) return;
    type SpeechRecognitionCtor = new () => {
      continuous: boolean;
      interimResults: boolean;
      lang: string;
      onresult:
        | ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void)
        | null;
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
        openHud(false);
      } catch {
        // ignore malformed payload
      }
    });
    return () => {
      unlisten.then((fn) => fn()).catch(() => {});
    };
  }, [openHud]);

  const handleTriggerClick = () => {
    if (isClosing || phase === "opening") {
      if (phase === "closing") {
        openHud(true);
      } else {
        closeHud();
      }
      return;
    }
    if (isVisibleSurface) {
      closeHud();
    } else {
      openHud(true);
    }
  };

  const dismiss = (id: string) => {
    setAlerts((prev) => prev.filter((a) => a.id !== id));
  };

  const handleDecision = (alert: HudAlert, decision: "approve" | "deny") => {
    invoke("send_hud_reply", {
      payload: JSON.stringify({
        type: "decision",
        decision,
        id: alert.id,
        repo: alert.repo,
      }),
    }).catch(() => {});
    showToast(decision === "approve" ? "Approved" : "Denied");
    dismiss(alert.id);
  };

  const submitReply = (e: React.FormEvent) => {
    e.preventDefault();
    const text = replyText.trim();
    if (!text) return;
    invoke("send_hud_reply", {
      payload: JSON.stringify({ type: "message", text }),
    }).catch(() => {});
    showToast("Sent");
    setReplyText("");
    closeHud();
  };

  const resetDemo = () => {
    setAlerts(INITIAL_ALERTS);
    openHud(true);
  };

  const handlePanelAnimationEnd = () => {
    if (effectiveAnim !== "subtle") return;
    if (phase === "opening") {
      clearPhaseTimer();
      phaseRef.current = "open";
      setPhase("open");
    } else if (phase === "closing") {
      finishClose();
    }
  };

  const showDomVisor = !isGenieActive;

  return (
    <div
      ref={rootRef}
      className={`hud-root ${
        !isVisibleSurface && !replyOpen ? "is-collapsed" : ""
      }`}
      data-tauri-drag-region
    >
      <button
        ref={triggerRef}
        type="button"
        className={`hud-trigger ${isVisibleSurface ? "is-open" : ""} ${
          hasAlerts ? "has-alerts" : "is-idle"
        }`}
        onClick={handleTriggerClick}
        title={isVisibleSurface ? "Collapse HUD" : "Open activity feed"}
      >
        <span
          className={`hud-dot ${
            toast ? "is-ok" : hasAlerts ? "is-alert" : "is-ok"
          }`}
        />
        <span className={`hud-trigger-label ${toast ? "is-toast" : ""}`}>
          {toast ??
            (hasAlerts
              ? `${alerts.length} alert${alerts.length > 1 ? "s" : ""}`
              : "All clear")}
        </span>
        {hasAlerts && !toast && (
          <span className="hud-timer">{latestElapsed}</span>
        )}
        {isVisibleSurface ? (
          <ChevronUp size={11} className="hud-chev is-visible" />
        ) : (
          <ChevronDown size={11} className="hud-chev" />
        )}
      </button>

      {(isVisibleSurface || replyOpen) && (
        <div
          ref={panelRef}
          className={`hud-panel anim-${effectiveAnim} state-${phase}`}
          onAnimationEnd={handlePanelAnimationEnd}
        >
          {isGenieActive && genieCapture && (
            <GenieMeshCanvas
              className="hud-genie-canvas"
              capture={genieCapture}
              targetProgress={phase === "closing" ? 1 : 0}
              durationMs={phase === "closing" ? GENIE_CLOSE_MS : GENIE_OPEN_MS}
              onComplete={handleGenieComplete}
            />
          )}

          <div
            className="hud-visor"
            style={{
              visibility: showDomVisor ? "visible" : "hidden",
              pointerEvents: phase === "closing" ? "none" : "auto",
            }}
          >
            {replyOpen && (
              <form className="hud-reply" onSubmit={submitReply}>
                <button
                  type="button"
                  className={`hud-icon-btn ${listening ? "is-recording" : ""}`}
                  onClick={() => setListening((l) => !l)}
                  title="Toggle voice (Alt+V)"
                >
                  <Mic size={13} />
                </button>
                <input
                  ref={inputRef}
                  className="hud-reply-input"
                  value={replyText}
                  onChange={(e) => setReplyText(e.target.value)}
                  placeholder={
                    listening ? "Listening..." : "Message active agent..."
                  }
                />
                <button type="submit" className="hud-icon-btn" title="Send">
                  <Send size={13} />
                </button>
              </form>
            )}

            {isVisibleSurface && (
              <div className="hud-feed">
                {hasAlerts ? (
                  <>
                    {alerts.map((alert) => (
                      <div
                        key={alert.id}
                        className="feed-item"
                        data-kind={alert.kind}
                      >
                        <AlertGlyph kind={alert.kind} />
                        <div className="feed-body">
                          <div className="feed-title">{alert.summary}</div>
                          <div className="feed-meta">
                            <span className="feed-source">{alert.repo}</span>
                            <span className="feed-sep"> · </span>
                            <span className="feed-age">{alert.age}</span>
                          </div>
                          {alert.actionable && (
                            <div className="feed-actions">
                              <button
                                type="button"
                                className="feed-btn feed-btn-approve"
                                onClick={() => handleDecision(alert, "approve")}
                              >
                                Approve
                              </button>
                              <button
                                type="button"
                                className="feed-btn feed-btn-deny"
                                onClick={() => handleDecision(alert, "deny")}
                              >
                                Deny
                              </button>
                            </div>
                          )}
                        </div>
                        <button
                          type="button"
                          className="feed-dismiss"
                          onClick={() => dismiss(alert.id)}
                          title="Dismiss"
                        >
                          <X size={12} />
                        </button>
                      </div>
                    ))}
                    {alerts.length > 1 && (
                      <div className="feed-footer">
                        <button
                          type="button"
                          className="feed-clear"
                          onClick={() => setAlerts([])}
                        >
                          Clear all
                        </button>
                      </div>
                    )}
                  </>
                ) : (
                  <div className="feed-empty">
                    <span>No active alerts</span>
                    <button
                      type="button"
                      className="hud-icon-btn"
                      onClick={resetDemo}
                      title="Restore sample alerts"
                    >
                      <RotateCw size={12} />
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
