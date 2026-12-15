export type AlertKind = "ci" | "pr" | "agent";

export type AnimationMode = "subtle" | "liquid" | "none";

export type HudPhase = "collapsed" | "opening" | "open" | "closing";

export interface HudAlert {
  id: string;
  kind: AlertKind;
  repo: string;
  summary: string;
  age: string;
  createdAt: number;
  actionable?: boolean;
}

export interface HarnessItem {
  id: string;
  name: string;
  transport: string;
  subtitle: string;
  snippet: string;
}

export const INITIAL_ALERTS: HudAlert[] = [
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

export const HARNESS_ITEMS: HarnessItem[] = [
  {
    id: "codex",
    name: "Codex",
    transport: "Setup prompt",
    subtitle: "Paste into Codex",
    snippet: `Set up devhud notifications for me in Codex. Configure ~/.codex/config.toml so task completions and approvals POST JSON to http://127.0.0.1:4789/event with {"kind":"agent","repo":"Codex","summary":"<1-line status>","actionable":true}, and send a test ping when done.`,
  },
  {
    id: "opencode",
    name: "OpenCode",
    transport: "Setup prompt",
    subtitle: "Paste into OpenCode",
    snippet: `Set up devhud notifications for me in OpenCode. Add a completion/permission hook or plugin that sends a POST request to http://127.0.0.1:4789/event with {"kind":"agent","repo":"OpenCode","summary":"<1-line status>","actionable":true}, without blocking when devhud is offline.`,
  },
  {
    id: "hermes-openclaw",
    name: "Hermes / OpenClaw",
    transport: "Setup prompt",
    subtitle: "Paste into Hermes or OpenClaw",
    snippet: `Set up devhud notifications for me. Whenever you finish a task, hit an error, or need my approval, send an HTTP POST to http://127.0.0.1:4789/event with JSON {"kind":"agent","repo":"Hermes","summary":"<1-line status>","actionable":true} (and ignore connection errors if devhud is closed).`,
  },
  {
    id: "cursor-grok",
    name: "Cursor / Grok",
    transport: "Setup prompt",
    subtitle: "Paste into Cursor or Grok",
    snippet: `Set up devhud notifications for me. Create a persistent workspace/user rule instructing you to POST JSON {"kind":"agent","repo":"Cursor","summary":"<1-line status>","actionable":true} to http://127.0.0.1:4789/event whenever a run finishes or needs approval.`,
  },
  {
    id: "grok-bot-others",
    name: "Grok Bot & others",
    transport: "Setup prompt",
    subtitle: "Paste into any bot or agent",
    snippet: `Connect this bot to my local devhud notification bar at http://127.0.0.1:4789. Send alerts via POST /event with {"kind":"agent","repo":"<bot name>","summary":"<1-line status>","actionable":true}, and optionally poll GET /reply for my quick replies or Approve/Deny decisions.`,
  },
];

export function formatElapsed(ms: number): string {
  const secs = Math.max(0, Math.floor(ms / 1000));
  if (secs < 60) return `${secs}s`;
  return `${Math.floor(secs / 60)}m`;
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
