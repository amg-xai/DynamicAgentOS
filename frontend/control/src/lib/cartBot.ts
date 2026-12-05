// The cart bot: once you approve a Food or Shopping result, AgentOS adds its items to your cart
// on the store's site (Blinkit, Zepto, Amazon) in its own browser window. You only check out.
// This module keeps the one run's progress for the small panel that shows it.
import { useSyncExternalStore } from "react";
import { get, post, type Mission } from "@/api";
import { cartOf } from "@/food/shopping";

export interface CartBotItem {
  name: string;
  quantity: number;
  status: "waiting" | "adding" | "added" | "not_found" | "failed" | "skipped";
  detail: string;
  link?: string;
}

export interface CartRun {
  id: string;
  site: string;
  state: "starting" | "waiting_for_you" | "adding" | "done" | "failed";
  message: string;
  items: CartBotItem[];
  /** Every store run shown here (one per store). */
  ids?: string[];
  /** Started elsewhere (e.g. approved on your phone), not by this tab. */
  remote?: boolean;
}

interface Status {
  available: boolean;
  reason: string;
  sites: string[];
}

let status: Status | null = null;
let run: CartRun | null = null;
const listeners = new Set<() => void>();
const publish = (next: CartRun | null) => {
  run = next;
  listeners.forEach((l) => l());
};

let loading: Promise<void> | null = null;

/** Ask once whether the bot can run here (live mode, switched on, browser installed). */
export function loadCartBot(): Promise<void> {
  // A failed answer (e.g. the server was restarting) is not remembered: ask again next time.
  loading ??= get<Status>("/cart-bot").then(
    (s) => void (status = s),
    () => {
      status = null;
      loading = null;
    },
  );
  return loading;
}

/** Whether approving this mission fills store carts with the bot (instead of opening a store).
 *  Food fills its grocery store; Shopping fills Amazon (and Blinkit for groceries you named). */
export function fillsCart(mission: Mission): boolean {
  if (!status?.available) return false;
  const contract = mission.planning?.contract;
  if (contract === "shopping_v1") return status.sites.includes("amazon_in");
  // A store the bot cannot fill (e.g. Zepto) is filled on Blinkit, searched by name.
  return (
    contract === "food_v1" &&
    (status.sites.includes(cartOf(mission).site ?? "") ||
      status.sites.includes("blinkit"))
  );
}

// The carts approving a result fills, store by store (from the reviewed outputs and your goal).
export interface CartPlanItem {
  name: string;
  quantity: number;
  picked: boolean;
}
export interface CartPlan {
  site: string;
  store: string;
  bot: boolean;
  items: CartPlanItem[];
}
export const loadCartPlan = (missionId: string) =>
  get<{ carts: CartPlan[]; reason?: string }>(
    `/cart-bot/missions/${missionId}/plan`,
  ).then((r) => r.carts);

// Your edits to a result's cart before approving it (quantities, removals, added items), by
// mission id. Approving fills the cart with this list instead of the reviewed one.
export interface CartEditItem {
  name: string;
  quantity: number;
  site?: string;
}
const cartEdits = new Map<string, CartEditItem[]>();
export const cartEditOf = (missionId: string) =>
  cartEdits.get(missionId) ?? null;
export function setCartEdit(missionId: string, items: CartEditItem[] | null) {
  if (items) cartEdits.set(missionId, items);
  else cartEdits.delete(missionId);
}

const STORES: Record<string, string> = {
  blinkit: "Blinkit",
  amazon_in: "Amazon",
  zepto: "Zepto",
};
const finished = (r: CartRun) => r.state === "done" || r.state === "failed";

/** Several store runs (Amazon, then Blinkit) shown as one: all items, one message per store. */
function combined(runs: CartRun[]): CartRun {
  const ids = runs.map((r) => r.id).filter(Boolean);
  if (runs.length === 1) return { ...runs[0], ids };
  const active = runs.find((r) => !finished(r)) ?? runs[runs.length - 1];
  return {
    id: active.id,
    site: runs.map((r) => STORES[r.site] ?? r.site).join(" + "),
    state: runs.every(finished)
      ? runs.some((r) => r.state === "done")
        ? "done"
        : "failed"
      : active.state,
    message: runs
      .map((r) => `${STORES[r.site] ?? r.site}: ${r.message}`)
      .join(" "),
    items: runs.flatMap((r) => r.items),
    ids,
  };
}

/** Start filling the carts for an approved mission and follow them until they end. */
export async function startCartBot(mission: Mission): Promise<void> {
  publish({
    id: "",
    site: "",
    state: "starting",
    message: "Opening the store…",
    items: [],
  });
  try {
    const edited = cartEditOf(mission.id);
    const first = await post<CartRun & { jobs?: CartRun[] }>(
      `/cart-bot/missions/${mission.id}`,
      edited ? { items: edited } : {},
    );
    setCartEdit(mission.id, null);
    let runs: CartRun[] = first.jobs ?? [first];
    publish(combined(runs));
    while (!runs.every(finished)) {
      await new Promise((r) => window.setTimeout(r, 1500));
      runs = await Promise.all(
        runs.map((r) =>
          finished(r) ? r : get<CartRun>(`/cart-bot/jobs/${r.id}`),
        ),
      );
      publish(combined(runs));
    }
  } catch (e) {
    publish({
      id: "",
      site: "",
      state: "failed",
      message: e instanceof Error ? e.message : String(e),
      items: run?.items ?? [],
    });
  }
}

/** Whether the bot's availability is known yet (it is asked for when cards load). */
export const cartBotKnown = () => status !== null;

export const dismissCartRun = () => {
  if (run) runIds(run).forEach((id) => dismissed.add(id));
  saveDismissed();
  publish(null);
};

// Runs started elsewhere (a phone approval, another tab) show here too. Finished ones show
// for a while, until you close them; one this tab started is followed by startCartBot.
const RECENT_S = 30 * 60;
const DISMISSED_KEY = "agentos.cartRuns.dismissed";
const dismissed = new Set<string>(
  JSON.parse(localStorage.getItem(DISMISSED_KEY) ?? "[]") as string[],
);
const saveDismissed = () =>
  localStorage.setItem(
    DISMISSED_KEY,
    JSON.stringify([...dismissed].slice(-50)),
  );
const runIds = (r: CartRun) => (r.ids ?? [r.id]).filter(Boolean);
let watching = false;

/** Poll for cart runs this tab did not start, and show the newest result's. */
export function watchCartRuns(): void {
  if (watching) return;
  watching = true;
  const tick = async () => {
    const localBusy = run !== null && !run.remote && !finished(run);
    if (!localBusy) {
      try {
        const { jobs, now } = await get<{
          jobs: (CartRun & { started: number })[];
          now: number;
        }>("/cart-bot/latest");
        const fresh = jobs.filter(
          (j) => !finished(j) || now - j.started < RECENT_S,
        );
        const shownHere = run !== null && fresh.every((j) => runIds(run!).includes(j.id));
        if (
          fresh.length > 0 &&
          !fresh.every((j) => dismissed.has(j.id)) &&
          (run === null || run.remote || !shownHere)
        ) {
          publish({ ...combined(fresh), remote: true });
        }
      } catch {
        // signed out or restarting: try again on the next tick
      }
    }
    window.setTimeout(() => void tick(), 4000);
  };
  void tick();
}

export function useCartRun(): CartRun | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => run,
  );
}
