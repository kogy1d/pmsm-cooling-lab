import { useEffect, useRef, useState, type ReactNode } from "react";

const TWEEN_DURATION_MS = 320;

function easeOutCubic(progress: number) {
  return 1 - Math.pow(1 - progress, 3);
}

export function AnimatedNumber({
  value,
  children,
}: {
  value: number;
  children: (displayValue: number) => ReactNode;
}) {
  const [displayValue, setDisplayValue] = useState(value);
  const currentValueRef = useRef(value);

  useEffect(() => {
    const fromValue = currentValueRef.current;

    if (fromValue === value) return;

    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      currentValueRef.current = value;
      setDisplayValue(value);
      return;
    }

    let animationFrame = 0;
    let startedAt: number | undefined;

    const tick = (timestamp: number) => {
      startedAt ??= timestamp;
      const progress = Math.min(1, (timestamp - startedAt) / TWEEN_DURATION_MS);
      const nextValue =
        fromValue + (value - fromValue) * easeOutCubic(progress);

      if (progress >= 1) {
        currentValueRef.current = value;
        setDisplayValue(value);
        return;
      }

      currentValueRef.current = nextValue;
      setDisplayValue(nextValue);
      animationFrame = window.requestAnimationFrame(tick);
    };

    animationFrame = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(animationFrame);
  }, [value]);

  return <>{children(displayValue)}</>;
}
