export type AlertKind = "ci" | "pr" | "agent";

export type AnimationMode = "subtle" | "liquid" | "none";

export type VoiceMode = "hold" | "toggle";

export type HudPhase = "collapsed" | "opening" | "open" | "closing";

export interface HudAlert {
  id: string;
  kind: AlertKind;
  repo: string;
  summary: string;
  createdAt: number;
  actionable?: boolean;
  /** How many identical non-actionable events collapsed into this row. */
  count?: number;
}

export interface HarnessItem {
  id: string;
  name: string;
  transport: string;
  subtitle: string;
  snippet: string;
}

/** Oldest non-actionable rows are dropped first; approvals are never dropped. */
export const MAX_QUEUE = 200;

export const UNIVERSAL_SETUP_PROMPT = `devhud is a lightweight local developer notification HUD running on http://127.0.0.1:4789. It shows non-intrusive alerts when you finish a task, hit an error, or need my approval.

Set up devhud notifications for yourself in this environment:
- Send a POST request to http://127.0.0.1:4789/event with JSON:
  {"agent":"<your name>","title":"<short 1-line summary>","body":"<optional details>","kind":"info" | "approval"}
- Use "kind":"approval" whenever you need my permission or decision before continuing.
- Optionally poll GET http://127.0.0.1:4789/reply to receive my quick replies or Approve/Deny decisions.`;

export interface HarnessStatusItem {
  id: string;
  installed: boolean;
  connected: boolean;
}

export const HARNESS_ITEMS: HarnessItem[] = [
  {
    id: "codex",
    name: "Codex",
    transport: "Setup prompt",
    subtitle: "Paste into Codex",
    snippet: `Set up devhud notifications for me in Codex. Configure ~/.codex/config.toml so task completions and approvals POST JSON to http://127.0.0.1:4789/event with {"kind":"agent","repo":"Codex","summary":"<1-line status>","actionable":false} for completions/status and "actionable":true only when approval is needed, then send a test ping ("actionable":false) when done.`,
  },
  {
    id: "opencode",
    name: "OpenCode",
    transport: "Setup prompt",
    subtitle: "Paste into OpenCode",
    snippet: `Set up devhud notifications for me in OpenCode. Add a completion/permission hook or plugin that sends a POST request to http://127.0.0.1:4789/event with {"kind":"agent","repo":"OpenCode","summary":"<1-line status>","actionable":false} for completions/status and "actionable":true only when approval is needed, without blocking when devhud is offline.`,
  },
  {
    id: "hermes-openclaw",
    name: "Hermes / OpenClaw",
    transport: "Setup prompt",
    subtitle: "Paste into Hermes or OpenClaw",
    snippet: `Set up devhud notifications for me. Whenever you finish a task, hit an error, or need my approval, send an HTTP POST to http://127.0.0.1:4789/event with JSON {"kind":"agent","repo":"Hermes","summary":"<1-line status>","actionable":false} for completions/errors and "actionable":true only when approval is needed (and ignore connection errors if devhud is closed).`,
  },
  {
    id: "cursor-grok",
    name: "Cursor / Grok",
    transport: "Setup prompt",
    subtitle: "Paste into Cursor or Grok",
    snippet: `Set up devhud notifications for me. Create a persistent workspace/user rule instructing you to POST JSON {"kind":"agent","repo":"Cursor","summary":"<1-line status>","actionable":false} for completions/status and "actionable":true only when approval is needed to http://127.0.0.1:4789/event.`,
  },
  {
    id: "grok-bot-others",
    name: "Other tools & bots",
    transport: "Universal prompt",
    subtitle: "DeepSeek, Qwen, Pi, OMP, Grok Bot, etc.",
    snippet: UNIVERSAL_SETUP_PROMPT,
  },
];

export function formatElapsed(ms: number): string {
  const secs = Math.max(0, Math.floor(ms / 1000));
  if (secs < 60) return `${secs}s`;
  if (secs < 3600) return `${Math.floor(secs / 60)}m`;
  return `${Math.floor(secs / 3600)}h`;
}

export function readStoredBool(key: string, fallback: boolean): boolean {
  try {
    const val = localStorage.getItem(key);
    return val === null ? fallback : val === "true";
  } catch {
    return fallback;
  }
}

export function readStoredAnimationMode(): AnimationMode {
  try {
    const val = localStorage.getItem("devhud.animationMode");
    if (val === "liquid" || val === "none" || val === "subtle") return val;
    return "liquid";
  } catch {
    return "liquid";
  }
}

export function readStoredVoiceMode(): VoiceMode {
  try {
    const val = localStorage.getItem("devhud.voiceMode");
    return val === "toggle" ? "toggle" : "hold";
  } catch {
    return "hold";
  }
}
