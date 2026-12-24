import { useEffect, useRef, type RefObject } from "react";

/** Close a popover on a press outside `root`, or on Escape. */
export function useDismiss(root: RefObject<HTMLElement | null>, open: boolean, close: () => void): void {
  // Held in a ref so a caller's inline closure does not re-subscribe per render.
  const latest = useRef(close);
  useEffect(() => {
    latest.current = close;
  });
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) latest.current();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") latest.current();
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [root, open]);
}
