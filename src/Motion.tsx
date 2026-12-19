import { useEffect, useRef, useState, ReactNode } from "react";

export function CheckDrawIcon({
  size = 13,
  className = "",
}: {
  size?: number;
  className?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      className={`check-draw-svg ${className}`}
    >
      <path
        d="M3.2 8.4L6.4 11.6L12.8 4.8"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="check-draw-path"
      />
    </svg>
  );
}

interface IconSlot {
  key: string;
  node: ReactNode;
  state: "idle" | "entering" | "exiting";
}

export function IconSwap({
  activeKey,
  children,
  className = "",
}: {
  activeKey: string;
  children: ReactNode;
  className?: string;
}) {
  const [slots, setSlots] = useState<IconSlot[]>([
    { key: activeKey, node: children, state: "idle" },
  ]);
  const currentKeyRef = useRef(activeKey);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    if (activeKey === currentKeyRef.current) {
      setSlots((prev) =>
        prev.map((s) => (s.key === activeKey ? { ...s, node: children } : s))
      );
      return;
    }

    const prevKey = currentKeyRef.current;
    currentKeyRef.current = activeKey;

    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }

    setSlots((prev) => {
      const outgoing = prev.find((s) => s.key === prevKey);
      const next: IconSlot[] = [];
      if (outgoing) {
        next.push({ ...outgoing, state: "exiting" });
      }
      next.push({ key: activeKey, node: children, state: "entering" });
      return next;
    });

    timerRef.current = window.setTimeout(() => {
      setSlots((prev) =>
        prev
          .filter((s) => s.key === currentKeyRef.current)
          .map((s) => ({ ...s, state: "idle" }))
      );
      timerRef.current = null;
    }, 200);
  }, [activeKey, children]);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  return (
    <span className={`icon-swap ${className}`}>
      {slots.map((slot) => (
        <span key={slot.key} className={`icon-swap-layer is-${slot.state}`}>
          {slot.node}
        </span>
      ))}
    </span>
  );
}
