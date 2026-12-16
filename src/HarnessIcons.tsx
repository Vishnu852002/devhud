export type HarnessId =
  | "auto"
  | "codex"
  | "claude"
  | "opencode"
  | "cursor"
  | "hermes";

export interface HarnessMeta {
  id: HarnessId;
  label: string;
}

export const KNOWN_HARNESSES: HarnessMeta[] = [
  { id: "auto", label: "Auto (last active window)" },
  { id: "codex", label: "Codex" },
  { id: "claude", label: "Claude Code" },
  { id: "opencode", label: "OpenCode" },
  { id: "cursor", label: "Cursor" },
  { id: "hermes", label: "Hermes" },
];

export function HarnessIcon({
  id,
  size = 14,
}: {
  id: HarnessId | string;
  size?: number;
}) {
  if (id === "auto") {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <circle cx="12" cy="12" r="3.5" fill="currentColor" />
        <path
          d="M12 3v3M12 18v3M3 12h3M18 12h3"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
        />
      </svg>
    );
  }

  return (
    <img
      src={`/harnesses/${id}.png`}
      alt={id}
      width={size}
      height={size}
      className="hud-harness-img"
      draggable={false}
    />
  );
}
