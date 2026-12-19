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
  ChevronDown,
  ChevronUp,
  Mic,
  Send,
  Square,
  Copy,
} from "lucide-react";
import { SettingsView } from "./SettingsView";
import { KNOWN_HARNESSES, HarnessIcon, HarnessId } from "./HarnessIcons";
import { CheckDrawIcon, IconSwap } from "./Motion";

interface TargetSession {
  hwnd: number;
  title: string;
  harness: string;
}
import { GenieMeshCanvas } from "./genie/GenieMeshCanvas";
import {
  captureHudPanelTexture,
  HudTextureCapture,
} from "./genie/hudSnapshot";
import {
  AlertKind,
  AnimationMode,
  VoiceMode,
  HudAlert,
  HudPhase,
  MAX_QUEUE,
  formatElapsed,
  readStoredAnimationMode,
  readStoredBool,
  readStoredVoiceMode,
} from "./types";
import "./App.css";

const HUD_WINDOW_WIDTH = 372;
const HUD_COLLAPSED_HEIGHT = 30;
const HUD_MIN_COLLAPSED_WIDTH = 84;
const HUD_MIN_EXPANDED_HEIGHT = 56;
const HUD_MAX_EXPANDED_HEIGHT = 560;
/** Rows shown before older activity moves behind "Show earlier". */
const FEED_PREVIEW_COUNT = 5;

const GENIE_OPEN_MS = 380;
const GENIE_CLOSE_MS = 300;
const SUBTLE_OPEN_MS = 170;
const SUBTLE_CLOSE_MS = 130;
const DISMISS_COLLAPSE_MS = 180;
const CONFIRM_HOLD_MS = 240;

function joinDictation(left: string, right: string): string {
  const a = left.trimEnd();
  const b = right.trimStart();
  if (!a) return b;
  if (!b) return a;
  return `${a} ${b}`;
}

const KIND_LABELS: Record<AlertKind, string> = {
  ci: "CI",
  pr: "Pull request",
  agent: "Agent",
};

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

/** Keep the queue bounded without ever discarding an unresolved approval. */
function capQueue(list: HudAlert[]): HudAlert[] {
  if (list.length <= MAX_QUEUE) return list;
  const out = [...list];
  for (let i = out.length - 1; i >= 0 && out.length > MAX_QUEUE; i--) {
    if (!out[i].actionable) out.splice(i, 1);
  }
  return out;
}

function alertFromPayload(data: Record<string, unknown>): HudAlert {
  return {
    id: crypto.randomUUID(),
    kind: data.kind === "ci" || data.kind === "pr" ? data.kind : "agent",
    repo: String(data.repo || "agent"),
    summary: String(data.summary || "Update"),
    createdAt: Date.now(),
    actionable: Boolean(data.actionable),
  };
}

function App() {
  if (getCurrentWindow().label === "settings") {
    return <SettingsView />;
  }

  const [alerts, setAlerts] = useState<HudAlert[]>([]);
  const [phase, setPhase] = useState<HudPhase>("collapsed");
  const [interactive, setInteractive] = useState(false);
  const [replyOpen, setReplyOpen] = useState(false);
  const [replyText, setReplyText] = useState("");
  const [sessions, setSessions] = useState<TargetSession[]>([]);
  const [selectedHarness, setSelectedHarness] = useState<HarnessId>("auto");
  const [selectedHwnd, setSelectedHwnd] = useState<number>(0);
  const [registeredHarnesses, setRegisteredHarnesses] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem("devhud.registeredHarnesses");
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  });

  const registerHarness = useCallback((name?: string) => {
    if (!name) return;
    const lower = name.toLowerCase();
    const match = KNOWN_HARNESSES.find(
      (h) => h.id !== "auto" && lower.includes(h.id)
    );
    if (!match) return;
    setRegisteredHarnesses((prev) => {
      if (prev.includes(match.id)) return prev;
      const next = [...prev, match.id];
      try {
        localStorage.setItem("devhud.registeredHarnesses", JSON.stringify(next));
      } catch {}
      return next;
    });
  }, []);

  useEffect(() => {
    alerts.forEach((a) => registerHarness(a.repo));
  }, [alerts, registerHarness]);
  const [listening, setListening] = useState(false);
  const [voiceOn, setVoiceOn] = useState(() =>
    readStoredBool("devhud.voiceOn", false)
  );
  const [voiceMode, setVoiceMode] = useState<VoiceMode>(readStoredVoiceMode);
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
  const [showAllActivity, setShowAllActivity] = useState(false);
  const [dismissingIds, setDismissingIds] = useState<Set<string>>(() => new Set());
  const [decidingMap, setDecidingMap] = useState<Record<string, "approve" | "deny">>({});
  const [expandedAlertId, setExpandedAlertId] = useState<string | null>(null);
  const [copiedAlertId, setCopiedAlertId] = useState<string | null>(null);
  const [replySent, setReplySent] = useState(false);

  const inputRef = useRef<HTMLInputElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const toastTimerRef = useRef<number | null>(null);
  const phaseTimerRef = useRef<number | null>(null);
  const replySentTimerRef = useRef<number | null>(null);
  const alertsRef = useRef<HudAlert[]>(alerts);
  const phaseRef = useRef<HudPhase>(phase);
  const animModeRef = useRef<AnimationMode>(animMode);
  const interactiveRef = useRef<boolean>(interactive);
  const replyOpenRef = useRef(replyOpen);
  const replyTextRef = useRef(replyText);
  const voiceOnRef = useRef(voiceOn);
  const voiceModeRef = useRef(voiceMode);

  alertsRef.current = alerts;

  phaseRef.current = phase;
  animModeRef.current = animMode;
  interactiveRef.current = interactive;
  replyOpenRef.current = replyOpen;
  replyTextRef.current = replyText;
  voiceOnRef.current = voiceOn;
  voiceModeRef.current = voiceMode;

  const effectiveAnim: AnimationMode =
    animMode === "none" || reducedMotion ? "none" : animMode;

  const isVisibleSurface = phase !== "collapsed";
  const isClosing = phase === "closing";
  const panelVisible = isVisibleSurface || replyOpen;
  const isGenieActive =
    effectiveAnim === "liquid" && (phase === "opening" || phase === "closing");
  const awaitingGenieFrame =
    effectiveAnim === "liquid" && phase === "opening" && !genieCapture;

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
    if (replySentTimerRef.current !== null) {
      window.clearTimeout(replySentTimerRef.current);
      replySentTimerRef.current = null;
    }
    phaseRef.current = "collapsed";
    interactiveRef.current = false;
    setPhase("collapsed");
    setInteractive(false);
    setReplyOpen(false);
    setReplySent(false);
    setListening(false);
    setGenieCapture(null);
    setShowAllActivity(false);
    setExpandedAlertId(null);
    invoke("set_hud_focusable", { focusable: false }).catch(() => {});
  }, []);

  const openHud = useCallback((interactiveFocus: boolean) => {
    const curr = phaseRef.current;
    if (curr === "open" || curr === "opening") {
      if (interactiveFocus && !interactiveRef.current) {
        interactiveRef.current = true;
        setInteractive(true);
        invoke("set_hud_focusable", { focusable: true }).catch(() => {});
        setTimeout(() => inputRef.current?.focus(), 40);
      }
      return;
    }

    const wasClosing = curr === "closing";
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
      }, GENIE_OPEN_MS + 260);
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

    if (mode === "liquid" && panelRef.current) {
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
      }, GENIE_CLOSE_MS + 260);
    }
  }, [finishClose]);

  // Capture the live panel exactly once when the curtain starts to open.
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
      if (e.key === "devhud.voiceOn") {
        setVoiceOn(e.newValue === "true");
      } else if (e.key === "devhud.voiceMode") {
        setVoiceMode(e.newValue === "toggle" ? "toggle" : "hold");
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

  // The product rule: no notifications means no window at all, not an empty pill.
  // Showing is the backend's job: it sizes the window while hidden, so the first
  // painted frame is already the alert, never a bare "devhud" pill.
  useEffect(() => {
    if (alerts.length > 0 || panelVisible) return;
    getCurrentWindow().hide().catch(() => {});
  }, [alerts.length, panelVisible]);

  // Restore focus to whatever the hotkey interrupted, and dismiss on outside click.
  useEffect(() => {
    invoke("watch_outside_click", { active: panelVisible }).catch(() => {});
    return () => {
      invoke("watch_outside_click", { active: false }).catch(() => {});
    };
  }, [panelVisible]);

  useEffect(() => {
    const unlisten = listen("hud-outside-click", () => {
      if (!panelVisible) return;
      // A typed reply is a draft: never throw it away from a stray click.
      if (replyOpenRef.current && replyTextRef.current.trim()) return;
      closeHud();
    });
    return () => {
      unlisten.then((fn) => fn()).catch(() => {});
    };
  }, [panelVisible, closeHud]);

  useEffect(() => {
    if (!panelVisible) return;
    const win = getCurrentWindow();
    let cancelled = false;
    const unlisten = win.onFocusChanged(({ payload: focused }) => {
      if (!focused && interactiveRef.current && !cancelled) {
        closeHud();
      }
    });
    return () => {
      cancelled = true;
      unlisten.then((fn) => fn()).catch(() => {});
    };
  }, [panelVisible, closeHud]);

  useEffect(() => {
    const onResize = () => setViewportW(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const hasAlerts = alerts.length > 0;
  const latestElapsed = hasAlerts ? formatElapsed(now - alerts[0].createdAt) : "";

  useEffect(() => {
    const syncSize = () => {
      if (!panelVisible) {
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
      if (panelVisible) {
        syncSize();
      }
    });
    observer.observe(el);
    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
    };
  }, [panelVisible, alerts, toast, latestElapsed, showAllActivity, expandedAlertId, dismissingIds.size]);

  useEffect(() => {
    if (alerts.length === 0) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [alerts.length]);

  const refreshSessions = () => {
    invoke<TargetSession[]>("list_target_sessions")
      .then((list) => setSessions(list))
      .catch(() => setSessions([]));
  };

  useEffect(() => {
    const openQuickReply = () => {
      setReplyOpen(true);
      setListening(false);
      refreshSessions();
      openHud(true);
      setTimeout(() => inputRef.current?.focus(), 40);
    };
    const onVoicePressed = () => {
      if (!voiceOnRef.current) return;
      setReplyOpen(true);
      if (voiceModeRef.current === "hold") {
        setListening(true);
      } else {
        setListening((prev) => !prev);
      }
      refreshSessions();
      openHud(true);
      setTimeout(() => inputRef.current?.focus(), 40);
    };
    const onVoiceReleased = () => {
      if (voiceModeRef.current === "hold") {
        setListening(false);
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.altKey && (e.key === "g" || e.key === "G")) {
        e.preventDefault();
        openQuickReply();
      } else if (e.altKey && (e.key === "v" || e.key === "V")) {
        e.preventDefault();
        if (e.repeat) return;
        onVoicePressed();
      } else if (e.key === "Escape" && panelVisible) {
        closeHud();
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === "v" || e.key === "V" || e.key === "Alt") {
        onVoiceReleased();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);

    const unlistenQuick = listen("hotkey-quick-reply", openQuickReply);
    const unlistenVoice = listen("hotkey-voice-reply", onVoicePressed);
    const unlistenVoiceRelease = listen("hotkey-voice-reply-released", onVoiceReleased);
    const unlistenCollapse = listen("hud-collapse", () => closeHud());

    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      unlistenQuick.then((fn) => fn()).catch(() => {});
      unlistenVoice.then((fn) => fn()).catch(() => {});
      unlistenVoiceRelease.then((fn) => fn()).catch(() => {});
      unlistenCollapse.then((fn) => fn()).catch(() => {});
    };
  }, [panelVisible, openHud, closeHud]);

  useEffect(() => {
    if (!listening) return;
    let disposed = false;
    let unlisten: (() => void) | null = null;
    let committed = replyTextRef.current.trim();
    let partial = "";

    const apply = () => {
      const next = joinDictation(committed, partial);
      if (!next) return;
      replyTextRef.current = next;
      setReplyText(next);
    };

    const stop = () => {
      if (disposed) return;
      disposed = true;
      unlisten?.();
      unlisten = null;
      invoke("stop_voice_dictation").catch(() => {});
    };

    listen<string>("voice-dictation", (event) => {
      if (disposed) return;
      let payload: { kind?: string; text?: string; message?: string };
      try {
        payload = JSON.parse(event.payload);
      } catch {
        return;
      }
      if (payload.kind === "partial") {
        partial = payload.text?.trim() ?? "";
        apply();
      } else if (payload.kind === "final") {
        const text = payload.text?.trim() ?? "";
        if (!text) return;
        committed = joinDictation(committed, text);
        partial = "";
        apply();
      } else if (payload.kind === "error") {
        console.error("devhud voice:", payload.message ?? "dictation failed");
        const detail = payload.message ?? "";
        showToast(
          /audio|input device|microphone|micro/i.test(detail)
            ? "No microphone found"
            : "Voice unavailable"
        );
        stop();
        setListening(false);
      } else if (payload.kind === "closed") {
        stop();
        setListening(false);
      }
    })
      .then((fn) => {
        if (disposed) {
          fn();
          invoke("stop_voice_dictation").catch(() => {});
          return;
        }
        unlisten = fn;
        invoke("start_voice_dictation").catch(() => {
          if (disposed) return;
          showToast("Voice unavailable");
          stop();
          setListening(false);
        });
      })
      .catch(() => {
        if (disposed) return;
        showToast("Voice unavailable");
        stop();
        setListening(false);
      });

    return stop;
  }, [listening]);

function playChime(actionable: boolean) {
  invoke("play_notification_sound", { actionable }).catch(() => {});
}

  useEffect(() => {
    const unlisten = listen<string>("hud-alert", (event) => {
      try {
        const data = JSON.parse(event.payload) as Record<string, unknown>;
        const incoming = alertFromPayload(data);
        if (readStoredBool("devhud.quietMode", false) && !incoming.actionable) {
          return;
        }
        if (readStoredBool("devhud.soundOn", false)) {
          playChime(Boolean(incoming.actionable));
        }
        setAlerts((prev) => {
          if (!incoming.actionable) {
            const idx = prev.findIndex(
              (a) =>
                !a.actionable &&
                a.kind === incoming.kind &&
                a.repo === incoming.repo &&
                a.summary === incoming.summary
            );
            if (idx >= 0) {
              const existing = prev[idx];
              const merged: HudAlert = {
                ...existing,
                createdAt: incoming.createdAt,
                count: (existing.count ?? 1) + 1,
              };
              return capQueue([
                merged,
                ...prev.filter((_, i) => i !== idx),
              ]);
            }
          }
          return capQueue([incoming, ...prev]);
        });
        // After updating alerts, ensure the window is sized and shown.
        // This must happen after the state update so React has rendered the
        // alert content before the window becomes visible, preventing the
        // "first-frame flash of empty pill" issue.
        invoke("set_hud_bounds", { width: HUD_WINDOW_WIDTH, height: 200 })
          .then(() => getCurrentWindow().show())
          .catch(() => {});
      } catch {
        // ignore malformed payload
      }
    });
    return () => {
      unlisten.then((fn) => fn()).catch(() => {});
    };
  }, [openHud]);

  const handleTriggerClick = () => {
    if (phase === "closing") {
      openHud(true);
      return;
    }
    if (phase === "opening") {
      closeHud();
      return;
    }
    if (isVisibleSurface) {
      closeHud();
    } else {
      // Opening the read-only feed should not steal keyboard focus from a game.
      openHud(false);
    }
  };

  const removeAlertsById = useCallback(
    (ids: string[]) => {
      const idSet = new Set(ids);
      const remaining = alertsRef.current.filter((a) => !idSet.has(a.id));
      alertsRef.current = remaining;
      setDismissingIds((prev) => {
        const next = new Set(prev);
        for (const id of ids) next.delete(id);
        return next;
      });
      setDecidingMap((prev) => {
        const next = { ...prev };
        for (const id of ids) delete next[id];
        return next;
      });
      if (remaining.length === 0 && phaseRef.current !== "collapsed") {
        closeHud();
      }
      setAlerts(remaining);
    },
    [closeHud]
  );

  const collapseAndRemove = useCallback(
    (ids: string[]) => {
      if (ids.length === 0) return;
      const delay = reducedMotion ? 100 : DISMISS_COLLAPSE_MS;
      setExpandedAlertId((curr) => (curr && ids.includes(curr) ? null : curr));
      setDismissingIds((prev) => {
        const next = new Set(prev);
        for (const id of ids) next.add(id);
        return next;
      });
      window.setTimeout(() => removeAlertsById(ids), delay);
    },
    [reducedMotion, removeAlertsById]
  );

  const dismiss = (id: string) => {
    if (dismissingIds.has(id)) return;
    collapseAndRemove([id]);
  };

  const clearActivity = () => {
    const ids = alerts
      .filter((a) => !a.actionable && !dismissingIds.has(a.id))
      .map((a) => a.id);
    collapseAndRemove(ids);
  };

  const copyAlertSummary = async (alert: HudAlert) => {
    try {
      await navigator.clipboard.writeText(`${alert.repo}: ${alert.summary}`);
      setCopiedAlertId(alert.id);
      window.setTimeout(
        () => setCopiedAlertId((prev) => (prev === alert.id ? null : prev)),
        1500
      );
    } catch {
      // ignore clipboard errors
    }
  };

  const handleDecision = (alert: HudAlert, decision: "approve" | "deny") => {
    if (decidingMap[alert.id] || dismissingIds.has(alert.id)) return;
    setDecidingMap((prev) => ({ ...prev, [alert.id]: decision }));
    invoke("send_hud_reply", {
      payload: JSON.stringify({
        type: "decision",
        decision,
        id: alert.id,
        repo: alert.repo,
      }),
    }).catch(() => {});
    showToast(decision === "approve" ? "Approved" : "Denied");
    const holdMs = reducedMotion ? 80 : 200;
    window.setTimeout(() => collapseAndRemove([alert.id]), holdMs);
  };

  const visibleHarnesses = KNOWN_HARNESSES.filter(
    (h) =>
      h.id === "auto" ||
      registeredHarnesses.includes(h.id) ||
      sessions.some((s) => s.harness === h.id)
  );

  const matchingSessions =
    selectedHarness === "auto"
      ? sessions
      : sessions.filter((s) => s.harness === selectedHarness);

  const submitReply = (e: React.FormEvent) => {
    e.preventDefault();
    if (replySent) return;
    const text = replyText.trim();
    if (!text) return;
    const effectiveHwnd =
      selectedHwnd !== 0
        ? selectedHwnd
        : selectedHarness !== "auto"
          ? matchingSessions[0]?.hwnd ?? 0
          : 0;
    const targetSession = sessions.find((s) => s.hwnd === effectiveHwnd);
    invoke("send_hud_reply", {
      payload: JSON.stringify({
        type: "message",
        text,
        harness: selectedHarness,
        hwnd: effectiveHwnd,
        sessionTitle: targetSession?.title ?? null,
      }),
    }).catch(() => {});
    showToast("Sent");
    setReplyText("");
    setReplySent(true);
    if (replySentTimerRef.current !== null) {
      window.clearTimeout(replySentTimerRef.current);
    }
    replySentTimerRef.current = window.setTimeout(() => {
      replySentTimerRef.current = null;
      setReplySent(false);
      closeHud();
    }, reducedMotion ? 100 : CONFIRM_HOLD_MS);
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

  const approvals = alerts.filter((a) => a.actionable);
  const activity = alerts.filter((a) => !a.actionable);
  const visibleActivity = showAllActivity
    ? activity
    : activity.slice(0, FEED_PREVIEW_COUNT);
  const hiddenActivityCount = activity.length - visibleActivity.length;
  const showDomVisor = !isGenieActive && !awaitingGenieFrame;
  const finalClose = isClosing && alerts.length === 0;

  const renderAlert = (alert: HudAlert) => {
    const isDismissing = dismissingIds.has(alert.id);
    const decision = decidingMap[alert.id];
    const isDetailOpen = expandedAlertId === alert.id;
    const isCopied = copiedAlertId === alert.id;
    const isStacked =
      !alert.actionable &&
      !showAllActivity &&
      activity.length > 2 &&
      dismissingIds.size === 0;

    return (
      <div
        key={alert.id}
        className={`feed-item-wrap ${isDismissing ? "is-dismissing" : ""}`}
      >
        <div className="feed-item-inner">
          <div
            className={`feed-item ${alert.actionable ? "is-approval" : "is-expandable"} ${
              isDetailOpen ? "is-detail-open" : ""
            }`}
            data-kind={alert.kind}
            onClick={() => {
              if (alert.actionable) return;
              if (isStacked) {
                setShowAllActivity(true);
                return;
              }
              setExpandedAlertId((curr) => (curr === alert.id ? null : alert.id));
            }}
          >
            <AlertGlyph kind={alert.kind} />
            <div className="feed-body">
              <div className="feed-title">
                {alert.summary}
                {(alert.count ?? 1) > 1 && (
                  <span className="feed-count">×{alert.count}</span>
                )}
              </div>
              <div className="feed-meta">
                <span className="feed-source">{alert.repo}</span>
                <span className="feed-sep"> · </span>
                <span className="feed-age">
                  {formatElapsed(now - alert.createdAt)}
                </span>
              </div>
              <div className={`hud-expand ${isDetailOpen ? "is-open" : ""}`}>
                <div className="hud-expand-inner">
                  <div className="feed-details">
                    <div className="feed-details-meta">
                      <span className="feed-kind-pill">
                        {KIND_LABELS[alert.kind]}
                      </span>
                      <span>
                        {new Date(alert.createdAt).toLocaleTimeString([], {
                          hour: "2-digit",
                          minute: "2-digit",
                          second: "2-digit",
                        })}
                      </span>
                    </div>
                    <button
                      type="button"
                      className={`feed-copy-btn ${
                        isCopied ? "is-ok is-confirming" : ""
                      }`}
                      onClick={(e) => {
                        e.stopPropagation();
                        copyAlertSummary(alert);
                      }}
                    >
                      <IconSwap activeKey={isCopied ? "copied" : "copy"}>
                        {isCopied ? (
                          <CheckDrawIcon size={11} />
                        ) : (
                          <Copy size={11} />
                        )}
                      </IconSwap>
                      <span>{isCopied ? "Copied" : "Copy"}</span>
                    </button>
                  </div>
                </div>
              </div>
              {alert.actionable && (
                <div className="feed-actions">
                  <button
                    type="button"
                    className={`feed-btn feed-btn-approve ${
                      decision === "approve" ? "is-confirming" : ""
                    }`}
                    disabled={Boolean(decision)}
                    onClick={() => handleDecision(alert, "approve")}
                  >
                    {decision === "approve" && <CheckDrawIcon size={11} />}
                    <span>{decision === "approve" ? "Approved" : "Approve"}</span>
                  </button>
                  <button
                    type="button"
                    className={`feed-btn feed-btn-deny ${
                      decision === "deny" ? "is-confirming" : ""
                    }`}
                    disabled={Boolean(decision)}
                    onClick={() => handleDecision(alert, "deny")}
                  >
                    {decision === "deny" && <CheckDrawIcon size={11} />}
                    <span>{decision === "deny" ? "Denied" : "Deny"}</span>
                  </button>
                </div>
              )}
            </div>
            {!alert.actionable && (
              <button
                type="button"
                className="feed-dismiss"
                onClick={(e) => {
                  e.stopPropagation();
                  dismiss(alert.id);
                }}
                title="Dismiss"
                aria-label="Dismiss notification"
              >
                <X size={12} />
              </button>
            )}
          </div>
        </div>
      </div>
    );
  };

  return (
    <div
      ref={rootRef}
      className={`hud-root ${!panelVisible ? "is-collapsed" : ""} ${
        finalClose ? "is-final-close" : ""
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
              : "devhud")}
        </span>
        {hasAlerts && !toast && (
          <span className="hud-timer">{latestElapsed}</span>
        )}
        <IconSwap
          activeKey={isVisibleSurface ? "up" : "down"}
          className={`hud-chev ${isVisibleSurface ? "is-visible" : ""}`}
        >
          {isVisibleSurface ? (
            <ChevronUp size={11} />
          ) : (
            <ChevronDown size={11} />
          )}
        </IconSwap>
      </button>

      {panelVisible && (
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
              <div className="hud-reply-wrap">
                <div className="hud-target-bar" role="group" aria-label="Target harness">
                  {visibleHarnesses.map((h) => {
                    const hasLive =
                      h.id === "auto" ||
                      sessions.some((s) => s.harness === h.id);
                    return (
                      <button
                        key={h.id}
                        type="button"
                        className={`hud-target-icon-btn ${
                          selectedHarness === h.id ? "is-active" : ""
                        } ${hasLive ? "is-live" : ""}`}
                        onClick={() => {
                          setSelectedHarness(h.id);
                          setSelectedHwnd(0);
                        }}
                        title={
                          h.id === "auto"
                            ? "Auto (last active window)"
                            : `${h.label}${hasLive ? " — running" : " — registered"}`
                        }
                        aria-label={h.label}
                      >
                        <HarnessIcon id={h.id} size={14} />
                      </button>
                    );
                  })}
                  {visibleHarnesses.length === 1 && (
                    <span className="hud-target-hint">
                      Send an event from an agent to register it
                    </span>
                  )}
                </div>
                <div className={`hud-expand ${matchingSessions.length > 1 ? "is-open" : ""}`}>
                  <div className="hud-expand-inner">
                    {matchingSessions.length > 1 && (
                      <select
                        className="hud-session-select"
                        value={selectedHwnd}
                        onChange={(e) => setSelectedHwnd(Number(e.target.value))}
                        aria-label="Target session"
                      >
                        <option value={0}>
                          {selectedHarness === "auto"
                            ? "Auto (last active window)"
                            : `First ${selectedHarness} window (${matchingSessions.length} open)`}
                        </option>
                        {matchingSessions.map((s) => (
                          <option key={s.hwnd} value={s.hwnd}>
                            {s.title}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                </div>
                <form className="hud-reply" onSubmit={submitReply}>
                  <button
                    type="button"
                    className={`hud-icon-btn ${listening ? "is-recording" : ""}`}
                    onClick={() => setListening((l) => !l)}
                    title={voiceMode === "hold" ? "Hold Alt+V or click to dictate" : "Toggle voice (Alt+V)"}
                    aria-label={listening ? "Stop voice dictation" : "Start voice dictation"}
                  >
                    <IconSwap activeKey={listening ? "stop" : "mic"}>
                      {listening ? (
                        <Square size={9} fill="currentColor" />
                      ) : (
                        <Mic size={13} />
                      )}
                    </IconSwap>
                  </button>
                  <input
                    ref={inputRef}
                    className="hud-reply-input"
                    value={replyText}
                    onChange={(e) => setReplyText(e.target.value)}
                    placeholder={
                      listening
                        ? "Listening..."
                        : selectedHarness === "auto"
                          ? "Message active agent..."
                          : `Message ${selectedHarness}...`
                    }
                  />
                  <button
                    type="submit"
                    className={`hud-icon-btn ${
                      replySent ? "is-ok is-confirming" : ""
                    }`}
                    disabled={replySent}
                    title={replySent ? "Sent" : "Send"}
                    aria-label={replySent ? "Reply sent" : "Send reply"}
                  >
                    <IconSwap activeKey={replySent ? "sent" : "send"}>
                      {replySent ? (
                        <CheckDrawIcon size={13} />
                      ) : (
                        <Send size={13} />
                      )}
                    </IconSwap>
                  </button>
                </form>
              </div>
            )}

            {hasAlerts && (
              <div className="hud-feed-region">
                {approvals.length > 0 && (
                  <section className="hud-approvals" aria-label="Needs approval">
                    <div className="hud-section-label">
                      Needs approval
                      <span className="hud-section-count">
                        {approvals.length}
                      </span>
                    </div>
                    <div className="hud-approvals-list">
                      {approvals.map(renderAlert)}
                    </div>
                  </section>
                )}

                {activity.length > 0 && (
                  <section className="hud-activity" aria-label="Activity">
                    {approvals.length > 0 && (
                      <div className="hud-section-label">Activity</div>
                    )}
                    <div
                      className={`hud-feed ${
                        showAllActivity ? "is-expanded" : ""
                      } ${
                        !showAllActivity &&
                        activity.length > 2 &&
                        dismissingIds.size === 0
                          ? "is-stacked"
                          : ""
                      }`}
                    >
                      {visibleActivity.map(renderAlert)}
                    </div>
                  </section>
                )}

                {(hiddenActivityCount > 0 ||
                  activity.length > 1 ||
                  showAllActivity) && (
                  <div className="hud-foot">
                    <div className="hud-foot-left">
                      {hiddenActivityCount > 0 && (
                        <button
                          type="button"
                          className="hud-foot-btn"
                          onClick={() => setShowAllActivity(true)}
                        >
                          {hiddenActivityCount} earlier
                          <ChevronDown size={11} />
                        </button>
                      )}
                      {showAllActivity && activity.length > FEED_PREVIEW_COUNT && (
                        <button
                          type="button"
                          className="hud-foot-btn"
                          onClick={() => setShowAllActivity(false)}
                        >
                          Show less
                          <ChevronUp size={11} />
                        </button>
                      )}
                    </div>
                    {activity.length > 1 && (
                      <button
                        type="button"
                        className="hud-foot-btn"
                        onClick={clearActivity}
                      >
                        Clear activity
                      </button>
                    )}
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
