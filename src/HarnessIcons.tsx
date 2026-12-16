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
  { id: "auto", label: "Auto" },
  { id: "codex", label: "Codex" },
  { id: "claude", label: "Claude" },
  { id: "opencode", label: "OpenCode" },
  { id: "cursor", label: "Cursor" },
  { id: "hermes", label: "Hermes" },
];

export function HarnessIcon({
  id,
  size = 13,
}: {
  id: HarnessId | string;
  size?: number;
}) {
  switch (id) {
    case "codex":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M12 2.5a9.5 9.5 0 1 0 9.5 9.5A9.51 9.51 0 0 0 12 2.5Zm0 2a7.5 7.5 0 0 1 6.49 3.74L12 12 5.51 8.24A7.5 7.5 0 0 1 12 4.5Zm-7.5 7.5a7.46 7.46 0 0 1 .52-2.74L11 12.73v6.71A7.5 7.5 0 0 1 4.5 12Zm8.5 7.44v-6.71l5.98-3.47A7.5 7.5 0 0 1 13 19.44Z"
            fill="currentColor"
          />
        </svg>
      );
    case "claude":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M12 2v20M4.93 4.93l14.14 14.14M2 12h20M4.93 19.07L19.07 4.93"
            stroke="#d97757"
            strokeWidth="2.2"
            strokeLinecap="round"
          />
        </svg>
      );
    case "opencode":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <rect x="3" y="4" width="18" height="16" rx="3" stroke="currentColor" strokeWidth="2" />
          <path d="M8 9.5 11 12l-3 2.5M13 14.5h3" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case "cursor":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M5 3.5 19.5 11l-6.2 1.8L11.5 19 5 3.5Z"
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinejoin="round"
            fill="currentColor"
            fillOpacity="0.18"
          />
        </svg>
      );
    case "hermes":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M4 15c3.5 0 5-3 8-3s4.5 3 8 3M6 10c2.5 0 3.8-2 6-2s3.5 2 6 2"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          />
          <circle cx="12" cy="17" r="1.5" fill="currentColor" />
        </svg>
      );
    default:
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <circle cx="12" cy="12" r="4" fill="currentColor" />
          <path
            d="M12 3v3M12 18v3M3 12h3M18 12h3"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          />
        </svg>
      );
  }
}
