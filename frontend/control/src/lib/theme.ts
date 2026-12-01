// Light / dark theme: "system" follows the OS, or you pin one (remembered). The theme is a
// data attribute on <html>; index.css remaps the palette for light, so components keep their
// classes. One shared store, so every component sees the same theme; applied before the first
// render to avoid a flash.
import { useSyncExternalStore } from "react";

export type ThemeMode = "system" | "light" | "dark";
type Theme = "light" | "dark";
const KEY = "agentos.theme";
const query = () => window.matchMedia?.("(prefers-color-scheme: light)");

function storedMode(): ThemeMode {
  try {
    const value = localStorage.getItem(KEY);
    return value === "light" || value === "dark" ? value : "system";
  } catch {
    return "system";
  }
}

export function effective(mode: ThemeMode): Theme {
  return mode === "system" ? (query()?.matches ? "light" : "dark") : mode;
}

let state: { mode: ThemeMode; theme: Theme } = { mode: "system", theme: "dark" };
const listeners = new Set<() => void>();

export function applyTheme(mode: ThemeMode = storedMode()): Theme {
  const theme = effective(mode);
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme;
  state = { mode, theme };
  listeners.forEach((l) => l());
  return theme;
}

export function setThemeMode(mode: ThemeMode) {
  try {
    if (mode === "system") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, mode);
  } catch {
    /* private mode: not remembered */
  }
  applyTheme(mode);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  const media = query();
  const follow = () => state.mode === "system" && applyTheme("system");
  // The research site shares this setting: a change there (another tab) applies here too.
  const shared = (e: StorageEvent) => (e.key === KEY || e.key === null) && applyTheme();
  media?.addEventListener("change", follow);
  window.addEventListener("storage", shared);
  return () => {
    listeners.delete(listener);
    media?.removeEventListener("change", follow);
    window.removeEventListener("storage", shared);
  };
}

export function useTheme() {
  const current = useSyncExternalStore(subscribe, () => state);
  const cycle = () =>
    setThemeMode(current.mode === "system" ? (current.theme === "dark" ? "light" : "dark") : current.mode === "light" ? "dark" : "system");
  return { mode: current.mode, theme: current.theme, setMode: setThemeMode, cycle };
}
