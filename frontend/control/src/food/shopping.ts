// Food hand-off after approval: the chosen store opens with your first item already searched,
// and Mission Control shows the guided shopping run. Links come only from the reviewed cart
// (built by the backend's site registry); AgentOS never fills a cart, orders or pays.
import type { Mission } from "@/api";
import { go } from "@/lib/router";

export interface CartLineView {
  name?: string;
  display: string;
  quantity: number;
  unit: string;
  match_title: string | null;
  price: number | null;
  handoff_url: string;
  searched: boolean;
}

export interface StoreScoreView {
  site: string;
  priced: number;
  needed: number;
  total: number;
  price_index: number | null;
  rating: number | null;
  ratings: number | null;
  searchable: boolean;
  score: number;
}

export interface CartView {
  site?: string;
  data_source?: string;
  lines?: CartLineView[];
  comparison?: StoreScoreView[];
}

export function cartOf(mission: Mission): CartView {
  return (mission.tasks.find((t) => t.id === "cart")?.outputs ?? {}) as CartView;
}

/** Only https links on the store's own domain are ever opened (defence in depth). */
export function safeStoreUrl(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && !parsed.username && !parsed.password ? parsed.href : null;
  } catch {
    return null;
  }
}

/**
 * Call at the moment you confirm approval (inside the press that approves): it opens a tab
 * while the browser still counts your press, then sends it to the store once the approval is
 * recorded. Returns callbacks for success and failure. Not a Food mission: no-ops.
 */
export function prepareStoreTab(mission: Mission) {
  const first = mission.planning?.contract === "food_v1" ? safeStoreUrl(cartOf(mission).lines?.[0]?.handoff_url) : null;
  if (!first) return { approved: () => undefined, failed: () => undefined };
  const pending = openAfterApproval(first);
  return {
    approved: () => {
      pending.approved();
      go("missions", mission.id, { shop: "1" });
    },
    failed: pending.failed,
  };
}

/** Inside the desktop app (Electron), whose link handler sends allowed sites to your browser. */
export const inDesktop = () => typeof navigator !== "undefined" && /\bElectron\//.test(navigator.userAgent);

/**
 * Open `url` once an approval is recorded. In a browser, a blank tab opens now (while the
 * press still counts, so it is not blocked as a popup) and is sent there on success or closed
 * on failure. The desktop app blocks blank tabs and hands allowed links to your browser, so
 * there the link itself opens only after success.
 */
export function openAfterApproval(url: string) {
  if (inDesktop()) {
    return { approved: () => void window.open(url, "_blank", "noopener,noreferrer"), failed: () => undefined };
  }
  const tab = window.open("", "_blank");
  return {
    approved: () => {
      if (!tab) return;
      tab.opener = null; // the site gets no handle on Mission Control
      tab.location.href = url;
    },
    failed: () => tab?.close(),
  };
}

const KEY = (missionId: string) => `agentos.shopping.${missionId}`;

export function loadRun(missionId: string): Record<string, "opened" | "got"> {
  try {
    return JSON.parse(localStorage.getItem(KEY(missionId)) ?? "{}");
  } catch {
    return {};
  }
}

export function saveRun(missionId: string, run: Record<string, "opened" | "got">) {
  try {
    localStorage.setItem(KEY(missionId), JSON.stringify(run));
  } catch {
    /* private mode: progress is not remembered */
  }
}
