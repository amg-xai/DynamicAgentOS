// One neon accent per role (brief §2). Scheduler is the Student role's study-planning
// agents, so it is an agent-level accent; Food and the cross-role Assistant get distinct hues.
export const ROLE_ACCENT: Record<string, string> = {
  trip: "#ffb020", // amber
  shopping: "#ff3df0", // magenta
  home: "#34d399", // green
  mail: "#3df5ff", // cyan
  developer: "#3b82f6", // blue
  creator: "#fb923c", // orange
  student: "#14b8a6", // teal
  food: "#a3e635", // lime
  assistant: "#f472b6", // rose
};
export const SCHEDULER_ACCENT = "#8b5cf6"; // violet

export const accentOf = (roleId: string) => ROLE_ACCENT[roleId] ?? "#94a3b8";

export type CoreState = "idle" | "thinking" | "error" | "done";

export const CORE_COLOR: Record<CoreState, string> = {
  idle: "#3df5ff",
  thinking: "#8b5cf6",
  error: "#f43f5e",
  done: "#ffffff",
};

export const BASE = "#05060a";
