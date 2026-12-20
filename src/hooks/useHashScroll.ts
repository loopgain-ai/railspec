import { useEffect } from "react";

export function scrollToLocationHash(
  behavior: ScrollBehavior = "instant"
): boolean {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return false;
  }
  const rawHash = window.location.hash;
  if (!rawHash || rawHash === "#") {
    return false;
  }
  let id: string;
  try {
    id = decodeURIComponent(rawHash.slice(1));
  } catch {
    id = rawHash.slice(1);
  }
  if (!id) {
    return false;
  }
  const target = document.getElementById(id);
  if (!target) {
    return false;
  }
  target.scrollIntoView({ behavior, block: "start" });
  return true;
}

/**
 * Scrolls to the element matching `window.location.hash` after a client-rendered
 * view mounts (since SPA routes render after the browser's initial fragment scroll).
 */
export function useHashScroll(dep?: unknown): void {
  useEffect(() => {
    if (typeof window === "undefined" || !window.location.hash) {
      return;
    }
    const rafId = window.requestAnimationFrame(() => {
      scrollToLocationHash("instant");
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [dep]);
}
