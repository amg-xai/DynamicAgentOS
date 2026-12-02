// System-wide data shared by every screen, polled every 10 s.
import { createContext, useContext, type ReactNode } from "react";
import { api, ApiError, type Mission, type Notification, type ProviderHealth, type Role, type Site, type SystemStatus } from "@/api";
import { rememberRepository } from "@/lib/approvalSites";
import { useApi } from "@/lib/hooks";

export interface Deck {
  roles: Role[];
  status: SystemStatus | undefined;
  health: ProviderHealth[];
  missions: Mission[];
  pendingActions: number;
  standingCount: number;
  notifications: Notification[];
  sites: Site[];
  error: string | null;
  /** The server is older than this app (endpoints missing): it needs a restart. */
  outdated: boolean;
  refresh: () => void;
}

const DeckContext = createContext<Deck | null>(null);

/** One failing endpoint must not blank the whole deck: keep what loaded, report the rest. */
async function loadDeck() {
  const results = await Promise.allSettled([
    api.roles(),
    api.status(),
    api.health(),
    api.missions(),
    api.actions("PENDING"),
    api.standing(),
    api.notifications(),
    api.sites(),
  ] as const);
  const value = <T,>(r: PromiseSettledResult<T>) => (r.status === "fulfilled" ? r.value : undefined);
  const [roles, status, health, missions, actions, standing, notifications, sites] = results;
  const failed = results.filter((r) => r.status === "rejected") as PromiseRejectedResult[];
  if (failed.length === results.length) throw failed[0].reason;
  // Endpoints this app needs return 404 on a server started before they existed.
  const outdated = failed.some((r) => r.reason instanceof ApiError && r.reason.status === 404);
  return {
    roles: value(roles) ?? [],
    status: value(status),
    health: value(health) ?? [],
    missions: value(missions) ?? [],
    pendingActions: value(actions)?.length ?? 0,
    standingCount: value(standing)?.items.length ?? 0,
    notifications: value(notifications) ?? [],
    sites: value(sites)?.sites ?? [],
    partialError: failed.length ? String(failed[0].reason?.message ?? failed[0].reason) : null,
    outdated,
  };
}

export function DeckProvider({ children }: { children: ReactNode }) {
  const { data, error, reload } = useApi(loadDeck, [], 10_000);
  rememberRepository(data?.status?.repository_url); // where approved Developer results go
  const value: Deck = {
    roles: data?.roles ?? [],
    status: data?.status,
    health: data?.health ?? [],
    missions: data?.missions ?? [],
    pendingActions: data?.pendingActions ?? 0,
    standingCount: data?.standingCount ?? 0,
    notifications: data?.notifications ?? [],
    sites: data?.sites ?? [],
    error: error ?? data?.partialError ?? null,
    outdated: data?.outdated ?? false,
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
