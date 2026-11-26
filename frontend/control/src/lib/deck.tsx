// System-wide data shared by every screen, polled every 10 s.
import { createContext, useContext, type ReactNode } from "react";
import { api, type Mission, type Notification, type ProviderHealth, type Role, type SystemStatus } from "@/api";
import { useApi } from "@/lib/hooks";

export interface Deck {
  roles: Role[];
  status: SystemStatus | undefined;
  health: ProviderHealth[];
  missions: Mission[];
  pendingActions: number;
  standingCount: number;
  notifications: Notification[];
  error: string | null;
  refresh: () => void;
}

const DeckContext = createContext<Deck | null>(null);

async function loadDeck() {
  const [roles, status, health, missions, actions, standing, notifications] = await Promise.all([
    api.roles(),
    api.status(),
    api.health(),
    api.missions(),
    api.actions("PENDING"),
    api.standing(),
    api.notifications(),
  ]);
  return { roles, status, health, missions, pendingActions: actions.length, standingCount: standing.items.length, notifications };
}

export function DeckProvider({ children }: { children: ReactNode }) {
  const { data, error, reload } = useApi(loadDeck, [], 10_000);
  const value: Deck = {
    roles: data?.roles ?? [],
    status: data?.status,
    health: data?.health ?? [],
    missions: data?.missions ?? [],
    pendingActions: data?.pendingActions ?? 0,
    standingCount: data?.standingCount ?? 0,
    notifications: data?.notifications ?? [],
    error,
    refresh: () => void reload(),
  };
  return <DeckContext.Provider value={value}>{children}</DeckContext.Provider>;
}

export function useDeck(): Deck {
  const deck = useContext(DeckContext);
  if (!deck) throw new Error("DeckProvider missing");
  return deck;
}

/** cyan = all good, amber = something offline/missing, red = degraded. */
export function healthTone(health: ProviderHealth[]): { color: string; hue: number; label: string } {
  if (health.some((h) => h.status === "degraded")) return { color: "#f43f5e", hue: 140, label: "Degraded provider" };
  if (health.some((h) => h.status === "missing_credentials"))
    return { color: "#ffb020", hue: 200, label: "Credentials missing" };
  if (health.length && health.every((h) => h.status === "offline"))
    return { color: "#ffb020", hue: 200, label: "Offline (fixtures)" };
  return { color: "#3df5ff", hue: 0, label: "Systems nominal" };
}
