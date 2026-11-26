// Tool stations around the deck and which real tools land on each. A beam to a station
// is drawn only for a logged tool call (or the scheduler's logged solver step).
import type { ProviderHealth } from "@/api";

export interface Station {
  id: string;
  label: string;
  icon: string; // lucide name from the activity allowlist
  tools: string[];
  providers: string[]; // integration providers whose mode the badge shows
}

export const STATIONS: Station[] = [
  { id: "search", label: "Search", icon: "search", tools: ["web_research", "product_search", "price_history"], providers: ["web_research", "product_search"] },
  { id: "maps", label: "Maps", icon: "map-pin", tools: ["places_search", "route_matrix", "travel_search"], providers: ["places", "routing", "travel"] },
  { id: "calendar", label: "Calendar", icon: "calendar", tools: ["calendar_create_event", "calendar_create_events"], providers: ["google_calendar"] },
  { id: "gmail", label: "Gmail", icon: "mail", tools: ["gmail_read", "gmail_send", "gmail_archive"], providers: ["gmail"] },
  { id: "home", label: "Home Assistant", icon: "house", tools: ["ha_states", "ha_call_service"], providers: ["home_assistant"] },
  { id: "files", label: "Files", icon: "file-text", tools: ["filesystem", "terminal", "git"], providers: [] },
  { id: "calc", label: "Calc / OR-Tools", icon: "scale", tools: [], providers: [] },
];

export function stationOfTool(toolId: string): string | null {
  return STATIONS.find((s) => s.tools.includes(toolId))?.id ?? null;
}

export type StationMode = "OFFLINE" | "FREE" | "LIVE" | "LOCAL";

/** The most capable mode among a station's providers; local-only stations say LOCAL. */
export function stationMode(station: Station, health: ProviderHealth[]): StationMode {
  if (!station.providers.length) return "LOCAL";
  const modes = health.filter((h) => station.providers.includes(h.provider)).map((h) => h.mode);
  if (modes.includes("live")) return "LIVE";
  if (modes.includes("free")) return "FREE";
  return "OFFLINE";
}
