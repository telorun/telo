import { useCallback, useState } from "react";
import { LOCAL_KEYS } from "../../storage-keys";

const KEY = LOCAL_KEYS.sidebarCollapsed;

function load(): boolean {
  try {
    return window.localStorage.getItem(KEY) === "true";
  } catch (error) {
    console.warn("Could not read the explorer's collapsed state", error);
    return false;
  }
}

/** The explorer's collapsed state, kept per Studio in `localStorage`. */
export function useSidebarCollapsed(): [boolean, (collapsed: boolean) => void] {
  const [collapsed, setCollapsedState] = useState<boolean>(load);
  const setCollapsed = useCallback((next: boolean) => {
    setCollapsedState(next);
    try {
      if (next) window.localStorage.setItem(KEY, "true");
      else window.localStorage.removeItem(KEY);
    } catch (error) {
      console.warn("Could not store the explorer's collapsed state", error);
    }
  }, []);
  return [collapsed, setCollapsed];
}
