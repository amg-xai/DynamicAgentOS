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
  packs?: number; // packs of the pick that cover the recipe's amount
  pick?: PickView | null; // why this listing was chosen (scored by code)
}

export interface PickView {
  score: number;
  pack: string | null; // "500 g"
  unit_price: string | null; // "₹48/kg"
  considered: number;
  reasons: string[];
  missing: string[];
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

// The shopping run's one store tab: every item opens in it, so a run of eight items is one tab
// that moves along, not eight. Named, so later opens find and reuse it.
export const STORE_TAB = "agentos-store";

/**
 * Open a store link in the shopping run's tab (reused across items). The store gets no handle
 * on Mission Control. The desktop app hands every allowed link to your own browser instead.
 */
export function openInStoreTab(url: string) {
  if (inDesktop()) return void window.open(url, "_blank", "noopener,noreferrer");
  const tab = window.open(url, STORE_TAB);
  try {
    if (tab) tab.opener = null; // a reused tab is already cross-origin and opener-free
  } catch {
    /* cross-origin: nothing to clear */
  }
  tab?.focus();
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
      // Blocked up front (no tab): try once more now rather than silently opening nothing.
      if (!tab) return void window.open(url, "_blank", "noopener,noreferrer");
      tab.opener = null; // the site gets no handle on Mission Control
      tab.location.href = url;
    },
    failed: () => tab?.close(),
  };
}

const KEY = (missionId: string) => `agentos.shopping.${missionId}`;

/** opened: in the store tab now; got: added to your cart; skipped: passed over this run. */
export type RunState = "opened" | "got" | "skipped";

export function loadRun(missionId: string): Record<string, RunState> {
  try {
    return JSON.parse(localStorage.getItem(KEY(missionId)) ?? "{}");
  } catch {
    return {};
  }
}

export function saveRun(missionId: string, run: Record<string, RunState>) {
  try {
    localStorage.setItem(KEY(missionId), JSON.stringify(run));
  } catch {
    /* private mode: progress is not remembered */
  }
}
