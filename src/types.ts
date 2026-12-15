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
    id: "openbot",
    name: "OpenBot",
    transport: "HTTP POST",
    subtitle: "Routine or webhook event payload",
    snippet: `POST http://127.0.0.1:4789/event\n{"kind":"agent","repo":"OpenBot","summary":"<1-line status>","actionable":true}`,
  },
  {
    id: "codex",
    name: "Codex CLI",
    transport: "TOML Notify",
    subtitle: "~/.codex/config.toml notify hook",
    snippet: `notify = ["curl", "-s", "-X", "POST", "http://127.0.0.1:4789/event", "-H", "Content-Type: application/json", "-d", "{\\"kind\\":\\"agent\\",\\"repo\\":\\"Codex CLI\\",\\"summary\\":\\"Task update\\"}"]`,
  },
  {
    id: "opencode",
    name: "OpenCode",
    transport: "Shell Hook",
    subtitle: "Post-task bridge curl dispatch",
    snippet: `curl -s -X POST http://127.0.0.1:4789/event -H "Content-Type: application/json" -d '{"kind":"agent","repo":"OpenCode","summary":"Task complete"}'`,
  },
  {
    id: "cursor",
    name: "Cursor",
    transport: "Agent Rule",
    subtitle: "Rule instruction for completion ping",
    snippet: `When a task finishes or needs approval, POST JSON to http://127.0.0.1:4789/event: {"kind":"agent","repo":"Cursor","summary":"<1-line status>","actionable":true}`,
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
